import {
  AstSymbolNode,
  CodeFile,
  DefStrength,
  DependencyEdge,
  FileImport,
  ParsedWorkspace,
  SupportedLanguage,
  SymbolKind,
} from '../types/context';
import { estimateTokens, prefilterFilesByQuery } from './scoringUtils';

export { estimateTokens };

export function detectLanguage(filePath: string): SupportedLanguage {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) {
    return 'typescript';
  }
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return 'javascript';
  }
  if (lower.endsWith('.py') || lower.endsWith('.pyw')) return 'python';
  if (lower.endsWith('.go')) return 'go';
  if (lower.endsWith('.c') || lower.endsWith('.h')) return 'c';
  if (
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh') ||
    lower.endsWith('.hxx') ||
    lower.endsWith('.inl') ||
    lower.endsWith('.ipp') ||
    lower.endsWith('.tcc')
  ) {
    return 'cpp';
  }
  if (lower.endsWith('.swift')) return 'swift';
  if (lower.endsWith('.php') || lower.endsWith('.phtml')) return 'php';
  if (
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.vue') ||
    lower.endsWith('.svelte')
  ) {
    return 'html';
  }
  if (lower.endsWith('.css') || lower.endsWith('.scss') || lower.endsWith('.less')) return 'css';
  if (lower.endsWith('.rs')) return 'rust';
  if (lower.endsWith('.java') || lower.endsWith('.kt') || lower.endsWith('.kts')) return 'java';
  if (lower.endsWith('.cs')) return 'csharp';
  if (lower.endsWith('.rb')) return 'ruby';
  if (lower.endsWith('.sql')) return 'sql';
  return 'other';
}

const STOP_IDENTIFIERS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'for', 'while', 'switch',
  'case', 'break', 'continue', 'default', 'try', 'catch', 'finally', 'throw', 'new',
  'await', 'async', 'import', 'export', 'from', 'as', 'type', 'interface', 'class',
  'extends', 'implements', 'public', 'private', 'protected', 'readonly', 'static',
  'true', 'false', 'null', 'undefined', 'void', 'string', 'number', 'boolean',
  'any', 'unknown', 'never', 'object', 'Promise', 'Array', 'Record', 'Partial',
  'Pick', 'Omit', 'Map', 'Set', 'Error', 'Math', 'Date', 'JSON', 'Object', 'console',
  'this', 'super', 'self', 'def', 'None', 'True', 'False', 'func', 'struct', 'package',
  'enum', 'trait', 'impl', 'pub', 'fn', 'mut', 'protocol', 'extension', 'actor',
  'include', 'require', 'require_once', 'include_once', 'namespace', 'using', 'sizeof',
  'int', 'char', 'float', 'double', 'long', 'short', 'unsigned', 'signed', 'bool',
  'div', 'span', 'section', 'header', 'footer', 'main', 'nav', 'html', 'head', 'body',
  'script', 'style', 'template', 'select', 'where', 'create', 'table', 'end',
]);

function extractIdentifiers(code: string, ownName: string): string[] {
  // Strip comments and strings before scanning identifier references
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/.*$/gm, ' ')
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\n])*\1/g, ' ');

  const ids = new Set<string>();
  const matches = stripped.match(/\b[A-Za-z_][A-Za-z0-9_]{1,}\b/g);
  if (!matches) return [];
  for (const id of matches) {
    if (!STOP_IDENTIFIERS.has(id) && id !== ownName) {
      ids.add(id);
    }
  }
  return Array.from(ids);
}

/**
 * Robust Tree-sitter style structural brace matcher.
 * Correctly handles regex literals (distinguishing division from regex),
 * template literals with nested ${...}, block/line comments, strings,
 * multi-line generics/angle brackets, and decorators.
 */
function findMatchingBrace(source: string, openBraceIdx: number): number {
  let depth = 0;
  let angleDepth = 0;
  const len = source.length;
  let i = openBraceIdx;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      const nl = source.indexOf('\n', i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    // Block comment
    if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    // Regex literal check: if '/' and not division
    if (ch === '/' && next !== '/' && next !== '*') {
      const prevTrimmed = source.slice(0, i).trimEnd();
      const lastWord = prevTrimmed.split(/[\s+\-*/%=<>!&|,;:({[\]}]+/).pop() || '';
      const isLikelyRegex =
        lastWord === 'return' ||
        lastWord === 'typeof' ||
        lastWord === 'instanceof' ||
        lastWord === 'yield' ||
        lastWord === 'case' ||
        lastWord === 'throw' ||
        ['=', '(', '[', '{', ',', ':', ';', '?', '!', '&', '|', '+', '-', '*', '%'].includes(prevTrimmed.slice(-1));

      if (isLikelyRegex) {
        i++; // skip opening '/'
        while (i < len) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === '[') {
            i++;
            while (i < len) {
              if (source[i] === '\\') { i += 2; continue; }
              if (source[i] === ']') { i++; break; }
              i++;
            }
            continue;
          }
          if (source[i] === '/') {
            i++;
            while (i < len && /[dgimsuy]/.test(source[i])) {
              i++;
            }
            break;
          }
          i++;
        }
        continue;
      }
    }

    // Single / Double quotes
    if (ch === '"' || ch === "'") {
      const quoteChar = ch;
      i++;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quoteChar) {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    // Template literal (handles nested ${ ... } expressions)
    if (ch === '`') {
      i++;
      let tplBraceDepth = 0;
      while (i < len) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === '$' && source[i + 1] === '{') {
          tplBraceDepth++;
          i += 2;
          continue;
        }
        if (tplBraceDepth > 0) {
          if (source[i] === '{') tplBraceDepth++;
          else if (source[i] === '}') tplBraceDepth--;
          i++;
          continue;
        }
        if (source[i] === '`') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    if (ch === '<' && depth === 0) {
      angleDepth++;
    } else if (ch === '>' && depth === 0 && angleDepth > 0) {
      angleDepth--;
    }

    if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return len - 1;
}

function getLineNumberAt(source: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < source.length; i++) {
    if (source[i] === '\n') line++;
  }
  return line;
}

function extractLeadingDoc(lines: string[], startLineOneBased: number): { doc: string; docStartLine: number } {
  const declText = lines[startLineOneBased - 1] ?? '';
  const declIndent = declText.match(/^[ \t]*/)?.[0].length ?? 0;

  let idx = startLineOneBased - 2; // 0-based line above declaration
  let blankCount = 0;
  while (idx >= 0 && lines[idx].trim() === '' && blankCount < 1) {
    blankCount++;
    idx--;
  }
  if (idx < 0 || lines[idx].trim() === '') return { doc: '', docStartLine: startLineOneBased };

  const lineIndent = (line: string) => line.match(/^[ \t]*/)?.[0].length ?? 0;
  const isLineDocComment = (line: string) => {
    const t = line.trim();
    return t.startsWith('//') || t.startsWith('#') || t.startsWith('--');
  };

  if (lineIndent(lines[idx]) > declIndent) {
    return { doc: '', docStartLine: startLineOneBased };
  }

  const collected: string[] = [];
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

function extractPythonBodyDocstring(lines: string[], sigEndIdx: number, endIdx: number): string {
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
    if (lines[j].includes(quote)) {
      break;
    }
  }
  return docLines.join('\n');
}

function parseTsJsImports(content: string): FileImport[] {
  const results: FileImport[] = [];
  const importRegex = /import\s+(?:type\s+)?([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(content)) !== null) {
    const clause = match[1];
    const spec = match[2];
    const names: string[] = [];
    const braceMatch = clause.match(/\{([\s\S]*?)\}/);
    if (braceMatch) {
      for (const part of braceMatch[1].split(',')) {
        const cleaned = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
        if (cleaned) names.push(cleaned);
      }
    }
    const defaultPart = clause.replace(/\{[\s\S]*?\}/, '').replace(',', '').trim();
    if (defaultPart && !defaultPart.startsWith('*')) {
      names.push(defaultPart);
    }
    results.push({ rawSpecifier: spec, resolvedFileId: null, importedNames: names });
  }
  return results;
}

function buildTsJsClassSkeleton(
  fullClassCode: string,
  headerLine: string,
  doc: string,
): string {
  const openIdx = fullClassCode.indexOf('{');
  if (openIdx === -1) return fullClassCode;
  const body = fullClassCode.slice(openIdx + 1, fullClassCode.lastIndexOf('}'));
  const lines = body.split('\n');
  const sigLines: string[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i++;
      continue;
    }
    // Class field arrow function / function expression (e.g., text: TextRespond = (...) => { ... })
    const arrowFieldMatch = trimmed.match(
      /^(?:(?:public|private|protected|readonly|static|override|abstract|declare|async)\s+)*([A-Za-z_$#][A-Za-z0-9_$]*)\s*[?!]?\s*(?::[^=]+)?=/,
    );
    if (arrowFieldMatch) {
      let sigBuffer = line;
      let j = i;
      while (j < lines.length && j - i < 8 && !sigBuffer.includes('=>') && !/\bfunction\b/.test(sigBuffer) && !trimmed.endsWith(';')) {
        j++;
        if (j < lines.length) sigBuffer += '\n' + lines[j];
      }
      const arrowOrFnIdx = sigBuffer.indexOf('=>') !== -1 ? sigBuffer.indexOf('=>') : sigBuffer.search(/\bfunction\b/);
      if (arrowOrFnIdx !== -1) {
        const lineStartOffset = lines.slice(0, i).join('\n').length + (i > 0 ? 1 : 0);
        const bodyBraceRel = sigBuffer.indexOf('{', arrowOrFnIdx);
        if (bodyBraceRel !== -1) {
          const bracePosInBody = lineStartOffset + bodyBraceRel;
          const endPos = findMatchingBrace(body, bracePosInBody);
          const startLineInClass = getLineNumberAt(body, bracePosInBody);
          const endLineInClass = getLineNumberAt(body, endPos);
          const foldedCount = Math.max(1, endLineInClass - startLineInClass - 1);
          const sigOnly = sigBuffer.slice(0, bodyBraceRel).trim();
          sigLines.push(`  ${sigOnly} { /* ... ${foldedCount} lines folded */ }`);
          i = endLineInClass;
          continue;
        }
      }
    }
    // Field or property signature without function body
    if (
      /^(?:public|private|protected|readonly|static|override|abstract|declare|\s)*[A-Za-z_$#][A-Za-z0-9_$]*\s*[?!]?\s*:\s*[^=]+;/.test(trimmed) &&
      !trimmed.includes('{')
    ) {
      sigLines.push(`  ${trimmed}`);
      i++;
      continue;
    }
    // Method declaration
    const methodMatch = trimmed.match(
      /^(?:(public|private|protected|async|static|override|abstract)\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(<[^>]*>)?\s*\(/,
    );
    if (methodMatch && !['if', 'for', 'while', 'switch', 'catch'].includes(methodMatch[2])) {
      // Collect signature up to '{'
      let sigBuffer = line;
      let j = i;
      while (j < lines.length && !sigBuffer.includes('{')) {
        j++;
        if (j < lines.length) sigBuffer += '\n' + lines[j];
      }
      const bracePosInBody = body.indexOf('{', body.split('\n').slice(0, i).join('\n').length);
      if (bracePosInBody !== -1) {
        const endPos = findMatchingBrace(body, bracePosInBody);
        const startLineInClass = getLineNumberAt(body, bracePosInBody);
        const endLineInClass = getLineNumberAt(body, endPos);
        const foldedCount = Math.max(1, endLineInClass - startLineInClass - 1);
        const sigOnly = sigBuffer.slice(0, sigBuffer.indexOf('{')).trim();
        sigLines.push(`  ${sigOnly} { /* ... ${foldedCount} lines folded */ }`);
        i = endLineInClass;
        continue;
      }
    }
    i++;
  }

  const prefix = doc ? `${doc}\n` : '';
  return `${prefix}${headerLine} {\n${sigLines.join('\n')}\n}`;
}

/**
 * Scans balanced parentheses, brackets, and braces across lines (ignoring comments and strings)
 * to determine the true end line index (0-based) of a top-level constant or export assignment.
 */
function findStatementEndLine(
  lines: string[],
  startIdx: number,
  mode: 'ts' | 'py' | 'go' | 'rs',
): number {
  let parenDepth = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let inBlockComment = false;
  let pyTripleQuote: string | null = null;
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
        if (next3 === pyTripleQuote) {
          pyTripleQuote = null;
          k += 3;
          continue;
        }
        k++;
        continue;
      }

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          k += 2;
          continue;
        }
        k++;
        continue;
      }

      if (mode === 'py' && ch === '#') break;
      if (mode !== 'py' && ch === '/' && next === '/') break;
      if (mode !== 'py' && ch === '/' && next === '*') {
        inBlockComment = true;
        k += 2;
        continue;
      }

      if (mode === 'py' && (next3 === '"""' || next3 === "'''")) {
        pyTripleQuote = next3;
        k += 3;
        continue;
      }

      if (ch === '"' || ch === "'" || (mode === 'ts' && ch === '`') || (mode === 'go' && ch === '`')) {
        const quote = ch;
        k++;
        while (k < len) {
          if (quote !== '`' && raw[k] === '\\') {
            k += 2;
            continue;
          }
          if (raw[k] === quote) {
            k++;
            break;
          }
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

    if (
      !inBlockComment &&
      !pyTripleQuote &&
      parenDepth <= 0 &&
      bracketDepth <= 0 &&
      braceDepth <= 0
    ) {
      const trimmedEnd = raw.trimEnd();
      if (trimmedEnd.endsWith('\\')) continue;
      if (trimmedEnd.endsWith('=') && !trimmedEnd.endsWith('=>')) continue;
      return j;
    }
  }
  return maxScan;
}

function parseTsJsSymbols(file: CodeFile): AstSymbolNode[] {
  const { content, id: fileId, path: filePath } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const coveredRanges: Array<[number, number]> = [];

  const isCovered = (lineNum: number) =>
    coveredRanges.some(([s, e]) => lineNum >= s && lineNum <= e);

  // Match top-level declarations (with optional export/async/declare)
  const declRegex =
    /^(export\s+(?:default\s+)?)?(?:declare\s+)?(async\s+)?(function|class|interface|type|enum|const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm;

  let match: RegExpExecArray | null;
  while ((match = declRegex.exec(content)) !== null) {
    const matchStart = match.index;
    const declLine = getLineNumberAt(content, matchStart);
    if (isCovered(declLine)) continue;

    // Ensure it's genuinely top-level (indent <= 2 spaces)
    const lineText = lines[declLine - 1] ?? '';
    if (/^\s{2,}/.test(lineText) && !lineText.trimStart().startsWith('export')) continue;

    const exported = Boolean(match[1]);
    const keyword = match[3];
    const name = match[4];

    // Look ahead from matchStart for '{' or '=' or ';'
    let kind: SymbolKind = 'const';
    if (keyword === 'function') kind = 'function';
    else if (keyword === 'class') kind = 'class';
    else if (keyword === 'interface') kind = 'interface';
    else if (keyword === 'type' || keyword === 'enum') kind = 'type';

    let endLine = declLine;
    const searchSlice = content.slice(matchStart);
    const firstBraceRel = searchSlice.indexOf('{');

    let hasBlock = false;
    let blockOpenAbs = -1;

    if (keyword === 'type') {
      // Type alias might be single line or multi-line object type
      const eqRel = searchSlice.indexOf('=');
      const afterEq = eqRel !== -1 ? searchSlice.slice(eqRel + 1).trimStart() : '';
      const typeBraceRel = eqRel !== -1 ? searchSlice.indexOf('{', eqRel) : -1;
      if (afterEq.startsWith('{') && typeBraceRel !== -1) {
        hasBlock = true;
        blockOpenAbs = matchStart + typeBraceRel;
      } else {
        endLine = findStatementEndLine(lines, declLine - 1, 'ts') + 1;
      }
    } else if (keyword === 'const' || keyword === 'let') {
      const stmtEndIdx = findStatementEndLine(lines, declLine - 1, 'ts');
      endLine = stmtEndIdx + 1;
      const stmtText = lines.slice(declLine - 1, endLine).join('\n');
      const arrowIdx = stmtText.indexOf('=>');
      if (arrowIdx !== -1) {
        kind = 'function';
        const arrowBraceRel = stmtText.indexOf('{', arrowIdx);
        if (arrowBraceRel !== -1) {
          hasBlock = true;
          blockOpenAbs = matchStart + arrowBraceRel;
        }
      } else {
        const eqIdx = stmtText.indexOf('=');
        const afterEq = eqIdx !== -1 ? stmtText.slice(eqIdx + 1).trimStart() : '';
        const objBraceRel = eqIdx !== -1 ? stmtText.indexOf('{', eqIdx) : -1;
        if (afterEq.startsWith('{') && objBraceRel !== -1) {
          hasBlock = true;
          blockOpenAbs = matchStart + objBraceRel;
        }
      }
    } else if (firstBraceRel !== -1) {
      hasBlock = true;
      blockOpenAbs = matchStart + firstBraceRel;
    }

    if (hasBlock && blockOpenAbs !== -1) {
      const closeAbs = findMatchingBrace(content, blockOpenAbs);
      endLine = getLineNumberAt(content, closeAbs);
      // Include trailing semicolon if on same line
      if (content[closeAbs + 1] === ';') {
        endLine = getLineNumberAt(content, closeAbs + 1);
      }
    }

    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    const actualStartLine = docStartLine;
    coveredRanges.push([actualStartLine, endLine]);

    const fullCode = lines.slice(actualStartLine - 1, endLine).join('\n');
    const lineCount = endLine - actualStartLine + 1;
    const refs = extractIdentifiers(fullCode, name);

    let skeletonCode = fullCode;
    if (kind === 'interface' || kind === 'type') {
      // Keep types/interfaces intact for zero-hallucination type safety!
      skeletonCode = fullCode;
    } else if (kind === 'class') {
      const headerLine = content.slice(matchStart, blockOpenAbs).trim();
      skeletonCode = buildTsJsClassSkeleton(fullCode, headerLine, doc);
    } else if (kind === 'const' && lineCount <= 10) {
      skeletonCode = fullCode;
    } else if (hasBlock && lineCount > 4) {
      const headerOnly = content.slice(matchStart, blockOpenAbs).trim();
      const foldedLines = Math.max(1, lineCount - 2);
      const topRefs = refs.slice(0, 4).join(', ');
      const refNote = topRefs ? ` | calls: ${topRefs}` : '';
      const prefix = doc ? `${doc}\n` : '';
      skeletonCode = `${prefix}${headerOnly} { /* ... ${foldedLines} lines folded${refNote} */ }`;
    }

    const nodeId = `${fileId}::${name}@${actualStartLine}`;
    nodes.push({
      id: nodeId,
      fileId,
      filePath,
      name,
      qualifiedName: `${filePath.split('/').pop()} › ${name}`,
      kind,
      exported,
      startLine: actualStartLine,
      endLine,
      lineCount,
      fullCode,
      skeletonCode,
      rawTokens: estimateTokens(fullCode),
      skeletonTokens: estimateTokens(skeletonCode),
      mapTokens: estimateTokens(`${filePath}:${actualStartLine} ${kind} ${name}`),
      docComment: doc,
      referencedIdentifiers: refs,
    });

    // If this is a class (> 20 lines), also extract its methods & class-field arrow/function properties!
    if (kind === 'class' && lineCount > 20 && blockOpenAbs !== -1) {
      const classBodyStartLine = getLineNumberAt(content, blockOpenAbs) + 1;
      for (let ln = classBodyStartLine; ln < endLine; ln++) {
        const rawLine = lines[ln - 1] ?? '';
        const trimmedMember = rawLine.trim();
        if (!trimmedMember || trimmedMember.startsWith('//') || trimmedMember.startsWith('/*')) continue;

        const methodMatch = rawLine.match(
          /^\s{1,6}(?:(?:public|private|protected|async|static|override|abstract|get|set)\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(/,
        );
        if (methodMatch && !['if', 'for', 'while', 'switch', 'catch', 'constructor'].includes(methodMatch[1])) {
          const mName = methodMatch[1];
          const lineOffsetAbs = lines.slice(0, ln - 1).join('\n').length + (ln > 1 ? 1 : 0);
          const mBraceRel = content.slice(lineOffsetAbs).indexOf('{');
          if (mBraceRel !== -1) {
            const mBraceAbs = lineOffsetAbs + mBraceRel;
            const mEndAbs = findMatchingBrace(content, mBraceAbs);
            const mEndLine = getLineNumberAt(content, mEndAbs);
            if (mEndLine < endLine && mEndLine - ln >= 2) {
              const mDoc = extractLeadingDoc(lines, ln);
              const mFull = lines.slice(mDoc.docStartLine - 1, mEndLine).join('\n');
              const mHeader = content.slice(lineOffsetAbs, mBraceAbs).trim();
              const mRefs = extractIdentifiers(mFull, mName);
              const mFolded = Math.max(1, mEndLine - ln - 1);
              const mSkel =
                mEndLine - ln >= 4
                  ? `${mDoc.doc ? mDoc.doc + '\n' : ''}${mHeader} { /* ... ${mFolded} lines folded */ }`
                  : mFull;
              nodes.push({
                id: `${fileId}::${name}.${mName}@${mDoc.docStartLine}`,
                fileId,
                filePath,
                name: `${name}.${mName}`,
                qualifiedName: `${name}.${mName}`,
                kind: 'method',
                exported,
                startLine: mDoc.docStartLine,
                endLine: mEndLine,
                lineCount: mEndLine - mDoc.docStartLine + 1,
                fullCode: mFull,
                skeletonCode: mSkel,
                rawTokens: estimateTokens(mFull),
                skeletonTokens: estimateTokens(mSkel),
                mapTokens: estimateTokens(`${filePath}:${mDoc.docStartLine} method ${name}.${mName}`),
                docComment: mDoc.doc,
                referencedIdentifiers: mRefs,
              });
              ln = mEndLine;
              continue;
            }
          }
        }

        // Class field arrow function / function expression:
        // e.g. `text: TextRespond = (text: string, arg?: ...) => { ... }` or `handler = function(...) { ... }`
        const fieldArrowMatch = rawLine.match(
          /^\s{1,6}(?:(?:public|private|protected|readonly|static|override|abstract|declare|async)\s+)*([A-Za-z_$#][A-Za-z0-9_$]*)\s*[?!]?\s*(?::[^=]*)?(?:=|$)/,
        );
        if (fieldArrowMatch && !['if', 'for', 'while', 'switch', 'catch', 'return'].includes(fieldArrowMatch[1])) {
          const mName = fieldArrowMatch[1].replace(/^#/, '');
          const lineOffsetAbs = lines.slice(0, ln - 1).join('\n').length + (ln > 1 ? 1 : 0);
          const lookahead = lines.slice(ln - 1, Math.min(endLine - 1, ln + 8)).join('\n');
          const eqRel = lookahead.indexOf('=');
          if (eqRel !== -1) {
            const afterEq = lookahead.slice(eqRel + 1);
            const arrowRel = afterEq.indexOf('=>');
            const fnExprMatch = afterEq.match(/\bfunction\b/);
            const fnRel = fnExprMatch && fnExprMatch.index !== undefined ? fnExprMatch.index : -1;
            const fnStartRel =
              arrowRel !== -1 && (fnRel === -1 || arrowRel < fnRel)
                ? eqRel + 1 + arrowRel
                : fnRel !== -1
                  ? eqRel + 1 + fnRel
                  : -1;
            if (fnStartRel !== -1) {
              const fnStartAbs = lineOffsetAbs + fnStartRel;
              const afterFnSlice = content.slice(fnStartAbs);
              const mBraceRel = afterFnSlice.indexOf('{');
              let mEndLine = ln;
              let mBraceAbs = -1;
              if (mBraceRel !== -1 && mBraceRel < 240) {
                mBraceAbs = fnStartAbs + mBraceRel;
                const mEndAbs = findMatchingBrace(content, mBraceAbs);
                mEndLine = getLineNumberAt(content, mEndAbs);
                if (content[mEndAbs + 1] === ';') {
                  mEndLine = getLineNumberAt(content, mEndAbs + 1);
                }
              } else {
                mEndLine = findStatementEndLine(lines, ln - 1, 'ts') + 1;
              }
              if (mEndLine < endLine) {
                const mDoc = extractLeadingDoc(lines, ln);
                const mFull = lines.slice(mDoc.docStartLine - 1, mEndLine).join('\n');
                const mRefs = extractIdentifiers(mFull, mName);
                const mFolded = Math.max(1, mEndLine - ln - 1);
                const mSkel =
                  mBraceAbs !== -1 && mEndLine - ln >= 3
                    ? `${mDoc.doc ? mDoc.doc + '\n' : ''}${content.slice(lineOffsetAbs, mBraceAbs).trim()} { /* ... ${mFolded} lines folded */ }`
                    : mFull;
                nodes.push({
                  id: `${fileId}::${name}.${mName}@${mDoc.docStartLine}`,
                  fileId,
                  filePath,
                  name: `${name}.${mName}`,
                  qualifiedName: `${name}.${mName}`,
                  kind: 'method',
                  exported,
                  startLine: mDoc.docStartLine,
                  endLine: mEndLine,
                  lineCount: mEndLine - mDoc.docStartLine + 1,
                  fullCode: mFull,
                  skeletonCode: mSkel,
                  rawTokens: estimateTokens(mFull),
                  skeletonTokens: estimateTokens(mSkel),
                  mapTokens: estimateTokens(`${filePath}:${mDoc.docStartLine} method ${name}.${mName}`),
                  docComment: mDoc.doc,
                  referencedIdentifiers: mRefs,
                });
                ln = mEndLine;
              }
            }
          }
        }
      }
    }
  }

  // Also index col-0 export default <expr> and CommonJS module.exports = ...
  const tailExportRe = /^(?:export\s+(default)\s+(?!(?:async\s+)?(?:function|class|abstract\s+class|interface)\b)|(module\.exports)\s*=)/gm;
  while ((match = tailExportRe.exec(content)) !== null) {
    const declLine = getLineNumberAt(content, match.index);
    if (isCovered(declLine)) continue;
    const endLine = findStatementEndLine(lines, declLine - 1, 'ts') + 1;
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    coveredRanges.push([docStartLine, endLine]);
    const name = match[1] ? 'default' : 'module.exports';
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const lineCount = endLine - docStartLine + 1;
    const skeletonCode =
      lineCount <= 10
        ? fullCode
        : `${lines[declLine - 1]}\n  /* ... ${lineCount - 1} lines folded */`;
    nodes.push(
      makeAstNode({
        file,
        name,
        kind: 'const',
        exported: true,
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
  }

  nodes.sort((a, b) => a.startLine - b.startLine);
  return nodes;
}

function findPythonSignatureEndIdx(lines: string[], startIdx: number): number {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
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
    if (paren <= 0 && bracket <= 0 && brace <= 0 && noComment.endsWith(':')) {
      return j;
    }
  }
  return startIdx;
}

function findPythonBlockEndIdx(lines: string[], sigEndIdx: number, baseIndent: number): number {
  let end = sigEndIdx;
  let inTriple: string | null = null;

  for (let j = sigEndIdx + 1; j < lines.length; j++) {
    const raw = lines[j];
    const trimmed = raw.trim();

    if (inTriple) {
      end = j;
      const occurrences = raw.split(inTriple).length - 1;
      if (occurrences % 2 === 1) inTriple = null;
      continue;
    }

    if (trimmed === '') {
      end = j;
      continue;
    }

    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= baseIndent) {
      break;
    }
    end = j;

    const tripleMatch = trimmed.match(/^("""|''')/);
    if (tripleMatch) {
      const q = tripleMatch[1];
      const count = trimmed.split(q).length - 1;
      if (count % 2 === 1) inTriple = q;
    }
  }

  while (end > sigEndIdx && lines[end].trim() === '') {
    end--;
  }
  return end;
}

export function buildPythonClassSkeleton(
  fullClassCode: string,
  classStartLine = 1,
  expandedMethodRanges: Array<{ name: string; startLine: number; endLine: number }> = [],
): string {
  const lines = fullClassCode.split('\n');
  if (lines.length <= 4) return fullClassCode;

  let classDefRel = 0;
  while (
    classDefRel < lines.length &&
    (lines[classDefRel].trim() === '' ||
      lines[classDefRel].trimStart().startsWith('#') ||
      lines[classDefRel].trimStart().startsWith('@'))
  ) {
    classDefRel++;
  }
  if (classDefRel >= lines.length) return fullClassCode;

  const classIndent = lines[classDefRel].match(/^\s*/)?.[0].length ?? 0;
  const classSigEndRel = findPythonSignatureEndIdx(lines, classDefRel);
  const out: string[] = [];

  for (let i = 0; i <= classSigEndRel; i++) {
    out.push(lines[i]);
  }

  let bodyIdx = classSigEndRel + 1;
  while (bodyIdx < lines.length && lines[bodyIdx].trim() === '') bodyIdx++;

  // Keep concise leading docstring if present
  if (bodyIdx < lines.length) {
    const t = lines[bodyIdx].trim();
    if (t.startsWith('"""') || t.startsWith("'''")) {
      const q = t.slice(0, 3);
      if (t.length > 3 && t.slice(3).includes(q)) {
        out.push(lines[bodyIdx]);
        bodyIdx++;
      } else {
        const docEnd = (() => {
          for (let j = bodyIdx + 1; j < lines.length; j++) {
            if (lines[j].includes(q)) return j;
          }
          return bodyIdx;
        })();
        if (docEnd - bodyIdx <= 4) {
          for (let j = bodyIdx; j <= docEnd; j++) out.push(lines[j]);
        } else {
          out.push(lines[bodyIdx]);
          out.push(lines[bodyIdx + 1]);
          const indentStr = lines[bodyIdx].match(/^\s*/)?.[0] ?? '    ';
          out.push(`${indentStr}... (${docEnd - bodyIdx - 1} docstring lines folded)`);
          out.push(lines[docEnd]);
        }
        bodyIdx = docEnd + 1;
      }
    }
  }

  let methodIndent: number | null = null;
  let memberCount = 0;

  for (let i = bodyIdx; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    if (indent <= classIndent) continue;

    if (trimmed.startsWith('@')) {
      if (methodIndent === null || indent === methodIndent) {
        // Peek ahead to check if this decorator belongs to a method
        let k = i + 1;
        while (k < lines.length && lines[k].trimStart().startsWith('@')) k++;
        if (k < lines.length && /^(?:async\s+)?def\s+/.test(lines[k].trim())) {
          if (methodIndent === null) methodIndent = indent;
          for (let d = i; d < k; d++) out.push(lines[d]);
          i = k - 1;
          continue;
        }
      }
    }

    const defMatch = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (defMatch && (methodIndent === null || indent === methodIndent)) {
      methodIndent = indent;
      memberCount++;
      const mSigEnd = findPythonSignatureEndIdx(lines, i);
      const mEnd = findPythonBlockEndIdx(lines, mSigEnd, indent);
      const absStart = classStartLine + i;
      const absEnd = classStartLine + mEnd;
      const expandedHit = expandedMethodRanges.find(
        (r) => r.startLine <= absEnd && r.endLine >= absStart,
      );

      for (let s = i; s <= mSigEnd; s++) {
        if (s === mSigEnd) {
          const folded = Math.max(1, mEnd - mSigEnd);
          const note = expandedHit
            ? ` # [expanded in <focal symbol="${expandedHit.name}"> below]`
            : ` # ... ${folded} lines folded`;
          out.push(`${lines[s]}${note}`);
        } else {
          out.push(lines[s]);
        }
      }
      i = mEnd;
      continue;
    }

    // Preserve direct class-level annotations / attributes
    if (methodIndent === null || indent <= methodIndent) {
      if (/^[A-Za-z_][A-Za-z0-9_]*\s*(?::[^=]+)?(?:=.*)?$/.test(trimmed)) {
        out.push(raw);
        memberCount++;
      }
    }
  }

  if (memberCount === 0) {
    return lines.length > 4
      ? `${lines.slice(0, classSigEndRel + 1).join('\n')}\n    # ... ${lines.length - classSigEndRel - 1} lines folded`
      : fullClassCode;
  }

  return out.join('\n');
}

function parsePythonSymbols(file: CodeFile): AstSymbolNode[] {
  const { content, id: fileId, path: filePath } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  let lastTopEndLine = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^(async\s+def|def|class)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (match) {
      const kind: SymbolKind = match[1] === 'class' ? 'class' : 'function';
      const name = match[2];

      let startIdx = i;
      while (startIdx > 0 && /^@[A-Za-z_]/.test(lines[startIdx - 1])) {
        startIdx--;
      }
      const decoratorStartLine = startIdx + 1;
      const leading = extractLeadingDoc(lines, decoratorStartLine);
      const startLine = leading.docStartLine > lastTopEndLine ? leading.docStartLine : decoratorStartLine;
      const effectiveLeadingDoc = startLine === leading.docStartLine ? leading.doc : '';

      const sigEndIdx = findPythonSignatureEndIdx(lines, i);
      const endIdx = findPythonBlockEndIdx(lines, sigEndIdx, 0);
      const endLine = endIdx + 1;

      const bodyDoc = extractPythonBodyDocstring(lines, sigEndIdx, endIdx);
      const docComment = [effectiveLeadingDoc, bodyDoc].filter(Boolean).join('\n');

      const fullCode = lines.slice(startLine - 1, endIdx + 1).join('\n');
      const lineCount = endLine - startLine + 1;
      const refs = extractIdentifiers(fullCode, name);

      if (kind === 'class') {
        const classSkeleton = buildPythonClassSkeleton(fullCode, startLine);
        nodes.push({
          id: `${fileId}::${name}@${startLine}`,
          fileId,
          filePath,
          name,
          qualifiedName: `${filePath.split('/').pop()} › ${name}`,
          kind: 'class',
          exported: !name.startsWith('_'),
          startLine,
          endLine,
          lineCount,
          fullCode,
          skeletonCode: classSkeleton,
          rawTokens: estimateTokens(fullCode),
          skeletonTokens: estimateTokens(classSkeleton),
          mapTokens: estimateTokens(`${filePath}:${startLine} class ${name}`),
          docComment,
          referencedIdentifiers: refs,
        });

        // Also extract method-level symbols inside class_definition
        let methodIndent: number | null = null;
        let lastMethodEndLine = sigEndIdx + 1;
        for (let mIdx = sigEndIdx + 1; mIdx <= endIdx; mIdx++) {
          const mLine = lines[mIdx];
          const mTrimmed = mLine.trim();
          if (!mTrimmed || mTrimmed.startsWith('#')) continue;
          const indent = mLine.match(/^\s*/)?.[0].length ?? 0;
          if (indent <= 0) continue;

          const defMatch = mTrimmed.match(/^(async\s+def|def)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
          if (!defMatch) continue;
          if (methodIndent === null) methodIndent = indent;
          if (indent !== methodIndent) continue;

          const methodName = defMatch[2];
          let mStartIdx = mIdx;
          while (
            mStartIdx > sigEndIdx + 1 &&
            lines[mStartIdx - 1].trimStart().startsWith('@') &&
            (lines[mStartIdx - 1].match(/^\s*/)?.[0].length ?? 0) === indent
          ) {
            mStartIdx--;
          }
          const mDecStartLine = mStartIdx + 1;
          const mLeading = extractLeadingDoc(lines, mDecStartLine);
          const mStartLine = mLeading.docStartLine > lastMethodEndLine ? mLeading.docStartLine : mDecStartLine;
          const mEffectiveLeadingDoc = mStartLine === mLeading.docStartLine ? mLeading.doc : '';

          const mSigEndIdx = findPythonSignatureEndIdx(lines, mIdx);
          const mEndIdx = findPythonBlockEndIdx(lines, mSigEndIdx, indent);
          const mEndLine = mEndIdx + 1;
          const mBodyDoc = extractPythonBodyDocstring(lines, mSigEndIdx, mEndIdx);
          const mDocComment = [mEffectiveLeadingDoc, mBodyDoc].filter(Boolean).join('\n');

          const mFull = lines.slice(mStartLine - 1, mEndIdx + 1).join('\n');
          const mLineCount = mEndLine - mStartLine + 1;
          const mRefs = extractIdentifiers(mFull, methodName);
          const mFolded = Math.max(1, mEndIdx - mSigEndIdx);
          const indentStr = mLine.match(/^\s*/)?.[0] ?? '    ';
          const mSigLines = lines.slice(mStartLine - 1, mSigEndIdx + 1).join('\n');
          const mSkel =
            mEndIdx - mSigEndIdx > 2
              ? `${mSigLines}\n${indentStr}    # ... ${mFolded} lines folded`
              : mFull;

          nodes.push({
            id: `${fileId}::${name}.${methodName}@${mStartLine}`,
            fileId,
            filePath,
            name: `${name}.${methodName}`,
            qualifiedName: `${name}.${methodName}`,
            kind: 'method',
            exported: !name.startsWith('_') && !methodName.startsWith('_'),
            startLine: mStartLine,
            endLine: mEndLine,
            lineCount: mLineCount,
            fullCode: mFull,
            skeletonCode: mSkel,
            rawTokens: estimateTokens(mFull),
            skeletonTokens: estimateTokens(mSkel),
            mapTokens: estimateTokens(`${filePath}:${mStartLine} method ${name}.${methodName}`),
            docComment: mDocComment,
            referencedIdentifiers: mRefs,
          });
          lastMethodEndLine = mEndLine;
          mIdx = mEndIdx;
        }
      } else {
        const sigText = lines.slice(startLine - 1, sigEndIdx + 1).join('\n');
        const skeletonCode =
          endIdx - sigEndIdx > 2
            ? `${sigText}\n    # ... ${endIdx - sigEndIdx} lines folded`
            : fullCode;

        nodes.push({
          id: `${fileId}::${name}@${startLine}`,
          fileId,
          filePath,
          name,
          qualifiedName: `${filePath.split('/').pop()} › ${name}`,
          kind,
          exported: !name.startsWith('_'),
          startLine,
          endLine,
          lineCount,
          fullCode,
          skeletonCode,
          rawTokens: estimateTokens(fullCode),
          skeletonTokens: estimateTokens(skeletonCode),
          mapTokens: estimateTokens(`${filePath}:${startLine} ${kind} ${name}`),
          docComment,
          referencedIdentifiers: refs,
        });
      }

      lastTopEndLine = endLine;
      i = endIdx;
      continue;
    }

    // Col-0 Python module-level UPPER_SNAKE_CASE constants & __all__ / __version__
    const constMatch = line.match(/^([A-Z][A-Z0-9_]+|__all__|__version__)\s*(?::\s*[^=\n]+)?=\s*(?!=)/);
    if (constMatch) {
      const name = constMatch[1];
      const declLine = i + 1;
      const stmtEndIdx = findStatementEndLine(lines, i, 'py');
      const endLine = stmtEndIdx + 1;
      const leading = extractLeadingDoc(lines, declLine);
      const actualStartLine = leading.docStartLine > lastTopEndLine ? leading.docStartLine : declLine;
      const doc = actualStartLine === leading.docStartLine ? leading.doc : '';
      const fullCode = lines.slice(actualStartLine - 1, endLine).join('\n');
      const lineCount = endLine - actualStartLine + 1;
      const skeletonCode =
        lineCount <= 8 ? fullCode : `${doc ? doc + '\n' : ''}${line}\n    # ... ${lineCount - 1} lines folded`;

      nodes.push(
        makeAstNode({
          file,
          name,
          kind: 'const',
          exported: !name.startsWith('_') || name === '__all__',
          startLine: actualStartLine,
          endLine,
          fullCode,
          skeletonCode,
          docComment: doc,
        }),
      );
      lastTopEndLine = endLine;
      i = stmtEndIdx;
    }
  }

  return nodes;
}

function parseGoImports(content: string, allFiles: CodeFile[]): FileImport[] {
  const results: FileImport[] = [];
  const specs: string[] = [];

  const singleRe = /^import\s+(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/gm;
  let m: RegExpExecArray | null;
  while ((m = singleRe.exec(content)) !== null) {
    specs.push(m[1]);
  }

  const blockRe = /import\s*\(([\s\S]*?)\)/g;
  while ((m = blockRe.exec(content)) !== null) {
    const inner = m[1];
    const lineRe = /(?:[A-Za-z_][A-Za-z0-9_]*\s+)?"([^"]+)"/g;
    let lm: RegExpExecArray | null;
    while ((lm = lineRe.exec(inner)) !== null) {
      specs.push(lm[1]);
    }
  }

  for (const spec of specs) {
    const pkgTail = spec.split('/').slice(-2).join('/');
    const shortPkg = spec.split('/').pop() ?? spec;
    const matched = allFiles.find((f) => {
      if (!f.path.endsWith('.go')) return false;
      const dir = f.path.split('/').slice(0, -1).join('/');
      return dir === spec || dir.endsWith(`/${pkgTail}`) || dir.endsWith(`/${shortPkg}`) || dir === shortPkg;
    });
    results.push({
      rawSpecifier: spec,
      resolvedFileId: matched ? matched.id : null,
      importedNames: [shortPkg],
    });
  }
  return results;
}

function parseGoSymbols(file: CodeFile): AstSymbolNode[] {
  const { content, id: fileId, path: filePath } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const covered: Array<[number, number]> = [];
  const isCovered = (ln: number) => covered.some(([s, e]) => ln >= s && ln <= e);

  // Match Go functions, receiver methods, and type struct/interface definitions
  const goDeclRe = /^(func\s+(?:\([^)]+\)\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(|type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b)/gm;

  let match: RegExpExecArray | null;
  while ((match = goDeclRe.exec(content)) !== null) {
    const matchStart = match.index;
    const declLine = getLineNumberAt(content, matchStart);
    if (isCovered(declLine)) continue;
    const isFunc = match[0].startsWith('func');
    let name = isFunc ? match[2] : match[3];
    let kind: SymbolKind = isFunc ? 'function' : match[4] === 'interface' ? 'interface' : 'type';

    if (isFunc) {
      const recvMatch = match[0].match(/^func\s+\(\s*[A-Za-z_][A-Za-z0-9_]*\s+\*?([A-Za-z_][A-Za-z0-9_]*)\s*\)/);
      if (recvMatch) {
        name = `${recvMatch[1]}.${name}`;
        kind = 'method';
      }
    }

    const searchSlice = content.slice(matchStart);
    const firstBraceRel = searchSlice.indexOf('{');
    let endLine = declLine;
    let blockOpenAbs = -1;
    if (firstBraceRel !== -1) {
      blockOpenAbs = matchStart + firstBraceRel;
      const closeAbs = findMatchingBrace(content, blockOpenAbs);
      endLine = getLineNumberAt(content, closeAbs);
    }

    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    covered.push([docStartLine, endLine]);
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const lineCount = endLine - docStartLine + 1;
    const shortName = name.includes('.') ? name.split('.').pop()! : name;
    const refs = extractIdentifiers(fullCode, shortName);

    let skeletonCode = fullCode;
    if (kind === 'function' || kind === 'method') {
      if (blockOpenAbs !== -1 && lineCount > 4) {
        const sigHeader = content.slice(matchStart, blockOpenAbs).trim();
        const folded = Math.max(1, lineCount - 2);
        const topRefs = refs.slice(0, 4).join(', ');
        const refNote = topRefs ? ` | calls: ${topRefs}` : '';
        skeletonCode = `${doc ? doc + '\n' : ''}${sigHeader} { /* ... ${folded} lines folded${refNote} */ }`;
      }
    }

    nodes.push({
      id: `${fileId}::${name}@${docStartLine}`,
      fileId,
      filePath,
      name,
      qualifiedName: `${filePath.split('/').pop()} › ${name}`,
      kind,
      exported: /^[A-Z]/.test(shortName),
      startLine: docStartLine,
      endLine,
      lineCount,
      fullCode,
      skeletonCode,
      rawTokens: estimateTokens(fullCode),
      skeletonTokens: estimateTokens(skeletonCode),
      mapTokens: estimateTokens(`${filePath}:${docStartLine} ${kind} ${name}`),
      docComment: doc,
      referencedIdentifiers: refs,
    });
  }

  // Top-level Go const / var blocks and single-item constant/var declarations
  for (let i = 0; i < lines.length; i++) {
    const declLine = i + 1;
    if (isCovered(declLine)) continue;
    const raw = lines[i];

    const grpMatch = raw.match(/^(const|var)\s*\(/);
    if (grpMatch) {
      const endIdx = findStatementEndLine(lines, i, 'go');
      const endLine = endIdx + 1;
      const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
      covered.push([docStartLine, endLine]);

      const innerNames: string[] = [];
      for (let j = i + 1; j <= endIdx; j++) {
        const im = lines[j].match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\b/);
        if (im && im[1] !== '_' && im[1] !== 'iota') {
          innerNames.push(im[1]);
        }
      }
      const name = innerNames.length > 0 ? innerNames.slice(0, 4).join(', ') : `${grpMatch[1]}_block`;
      const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
      const lineCount = endLine - docStartLine + 1;
      const skeletonCode =
        lineCount <= 12
          ? fullCode
          : `${doc ? doc + '\n' : ''}${raw}\n\t// ... ${lineCount - 2} lines folded\n)`;
      nodes.push(
        makeAstNode({
          file,
          name,
          kind: 'const',
          exported: innerNames.some((n) => /^[A-Z]/.test(n)),
          startLine: docStartLine,
          endLine,
          fullCode,
          skeletonCode,
          docComment: doc,
        }),
      );
      i = endIdx;
      continue;
    }

    const singleMatch = raw.match(/^(const|var)\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (singleMatch) {
      const name = singleMatch[2];
      const endIdx = findStatementEndLine(lines, i, 'go');
      const endLine = endIdx + 1;
      const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
      covered.push([docStartLine, endLine]);
      const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
      const lineCount = endLine - docStartLine + 1;
      const skeletonCode =
        lineCount <= 8
          ? fullCode
          : `${doc ? doc + '\n' : ''}${raw}\n\t// ... ${lineCount - 1} lines folded`;
      nodes.push(
        makeAstNode({
          file,
          name,
          kind: 'const',
          exported: /^[A-Z]/.test(name),
          startLine: docStartLine,
          endLine,
          fullCode,
          skeletonCode,
          docComment: doc,
        }),
      );
      i = endIdx;
    }
  }

  nodes.sort((a, b) => a.startLine - b.startLine);
  return nodes;
}

function parsePythonImports(content: string, allFiles: CodeFile[]): FileImport[] {
  const results: FileImport[] = [];
  const fromRe = /^from\s+\.*([A-Za-z0-9_.]+)\s+import\s+(.+)$/gm;
  let m: RegExpExecArray | null;
  while ((m = fromRe.exec(content)) !== null) {
    const modPath = m[1].replace(/\./g, '/');
    const names = m[2]
      .split(',')
      .map((s) => s.trim().split(/\s+as\s+/)[0].trim())
      .filter(Boolean);
    const matched = allFiles.find(
      (f) =>
        f.language === 'python' &&
        (f.path.endsWith(`${modPath}.py`) || f.path.endsWith(`${modPath}/__init__.py`)),
    );
    results.push({ rawSpecifier: m[1], resolvedFileId: matched?.id ?? null, importedNames: names });
  }

  const impRe = /^import\s+([A-Za-z0-9_.]+)/gm;
  while ((m = impRe.exec(content)) !== null) {
    const modPath = m[1].replace(/\./g, '/');
    const shortName = m[1].split('.').pop() ?? m[1];
    const matched = allFiles.find(
      (f) => f.language === 'python' && f.path.endsWith(`${modPath}.py`),
    );
    results.push({
      rawSpecifier: m[1],
      resolvedFileId: matched?.id ?? null,
      importedNames: [shortName],
    });
  }
  return results;
}

function makeAstNode(params: {
  file: CodeFile;
  name: string;
  qualifiedName?: string;
  kind: SymbolKind;
  exported: boolean;
  startLine: number;
  endLine: number;
  fullCode: string;
  skeletonCode: string;
  docComment: string;
  shortName?: string;
  defStrength?: DefStrength;
}): AstSymbolNode {
  const {
    file,
    name,
    qualifiedName,
    kind,
    exported,
    startLine,
    endLine,
    fullCode,
    skeletonCode,
    docComment,
    shortName,
    defStrength,
  } = params;
  return {
    id: `${file.id}::${name}@${startLine}`,
    fileId: file.id,
    filePath: file.path,
    name,
    qualifiedName: qualifiedName ?? `${file.path.split('/').pop()} › ${name}`,
    kind,
    exported,
    startLine,
    endLine,
    lineCount: Math.max(1, endLine - startLine + 1),
    fullCode,
    skeletonCode,
    rawTokens: estimateTokens(fullCode),
    skeletonTokens: estimateTokens(skeletonCode),
    mapTokens: estimateTokens(`${file.path}:${startLine} ${kind} ${name}`),
    docComment,
    referencedIdentifiers: extractIdentifiers(fullCode, shortName ?? name),
    defStrength: defStrength ?? (kind === 'module' ? undefined : 'parsed'),
  };
}

function parseCIncludes(filePath: string, content: string, allFiles: CodeFile[]): FileImport[] {
  const results: FileImport[] = [];
  const re = /^\s*#include\s+"([^"]+)"/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const spec = m[1];
    const resolvedId =
      resolveImportPath(filePath, spec.startsWith('.') ? spec : `./${spec}`, allFiles) ??
      allFiles.find((f) => f.path.endsWith(`/${spec}`) || f.path === spec)?.id ??
      null;
    results.push({
      rawSpecifier: spec,
      resolvedFileId: resolvedId,
      importedNames: [spec.split('/').pop() ?? spec],
    });
  }
  return results;
}

const CONTROL_FLOW_WORDS = new Set([
  'if', 'else', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'do', 'try',
]);

function parseCCppSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const covered: Array<[number, number]> = [];
  const isCovered = (ln: number) => covered.some(([s, e]) => ln >= s && ln <= e);

  // 1. Struct / Class / Enum / Namespace
  const typeRe = /^(?:typedef\s+)?(struct|class|enum(?:\s+class)?|namespace)\s+([A-Za-z_][A-Za-z0-9_]*)\b/gm;
  let m: RegExpExecArray | null;
  while ((m = typeRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    if (isCovered(declLine)) continue;
    const openRel = content.slice(startIdx).indexOf('{');
    const semiRel = content.slice(startIdx).indexOf(';');
    if (openRel === -1 || (semiRel !== -1 && semiRel < openRel)) continue;

    const openAbs = startIdx + openRel;
    const closeAbs = findMatchingBrace(content, openAbs);
    let endLine = getLineNumberAt(content, closeAbs);
    if (content[closeAbs + 1] === ';') endLine = getLineNumberAt(content, closeAbs + 1);

    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    covered.push([docStartLine, endLine]);
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const kind: SymbolKind = m[1].startsWith('class') ? 'class' : 'type';
    const header = content.slice(startIdx, openAbs).trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      endLine - docStartLine + 1 > 6
        ? `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ };`
        : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name: m[2],
        kind,
        exported: true,
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
  }

  // 2. Top-level / Class::Method function definitions
  const fnRe = /^([A-Za-z_~][A-Za-z0-9_:<>*& \t]*?)(?:[ \t]+[*&\t ]*|[*&]+[ \t]*)([*&\s]*[A-Za-z_~][A-Za-z0-9_:]*(?:::[A-Za-z_~][A-Za-z0-9_]*)?)[ \t]*\([^;{}]*\)[ \t\r\n]*(?:const[ \t\r\n]*)?(?:noexcept[ \t\r\n]*)?(?:override[ \t\r\n]*)?\{/gm;
  while ((m = fnRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    if (isCovered(declLine)) continue;
    const name = m[2].replace(/^[*&\s]+/, '');
    const shortName = name.includes('::') ? name.split('::').pop()! : name;
    if (CONTROL_FLOW_WORDS.has(shortName)) continue;

    const openAbs = startIdx + m[0].lastIndexOf('{');
    const closeAbs = findMatchingBrace(content, openAbs);
    const endLine = getLineNumberAt(content, closeAbs);
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    covered.push([docStartLine, endLine]);

    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const header = content.slice(startIdx, openAbs).trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      endLine - docStartLine + 1 > 4
        ? `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`
        : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind: name.includes('::') ? 'method' : 'function',
        exported: !m[1].includes('static'),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
        shortName,
      }),
    );
  }

  return nodes;
}

function parseSwiftSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  let currentType = '';
  let currentTypeEnd = 0;

  const swiftRe =
    /^([ \t]*)(?:@[A-Za-z_][A-Za-z0-9_]*(?:\([^)]*\))?[ \t]+)*(?:(?:public|private|internal|open|fileprivate|final|static|class|override|mutating|nonmutating|async|throws)[ \t]+)*(func|class|struct|enum|protocol|extension|actor)[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = swiftRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    const indent = m[1].length;
    if (indent > 6) continue; // skip deeply nested closures

    if (declLine > currentTypeEnd) currentType = '';

    const openRel = content.slice(startIdx).indexOf('{');
    if (openRel === -1) continue;
    const openAbs = startIdx + openRel;
    const closeAbs = findMatchingBrace(content, openAbs);
    const endLine = getLineNumberAt(content, closeAbs);
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);

    const kw = m[2];
    const rawName = m[3];
    let kind: SymbolKind = 'type';
    let name = rawName;
    if (kw === 'func') {
      if (indent > 0 && currentType && declLine <= currentTypeEnd) {
        kind = 'method';
        name = `${currentType}.${rawName}`;
      } else {
        kind = 'function';
      }
    } else if (kw === 'class' || kw === 'actor' || kw === 'extension' || kw === 'struct') {
      kind = kw === 'struct' ? 'type' : 'class';
      currentType = rawName;
      currentTypeEnd = endLine;
    } else if (kw === 'protocol') {
      kind = 'interface';
      currentType = rawName;
      currentTypeEnd = endLine;
    }

    const lineText = lines[declLine - 1] ?? '';
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const header = content.slice(startIdx, openAbs).trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      kind === 'interface' || endLine - docStartLine + 1 <= 4
        ? fullCode
        : `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: !lineText.includes('private ') && !lineText.includes('fileprivate '),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
        shortName: rawName,
      }),
    );
  }
  return nodes;
}

function parsePhpImports(filePath: string, content: string, allFiles: CodeFile[]): FileImport[] {
  const results: FileImport[] = [];
  const reqRe = /(?:require|require_once|include|include_once)\s*(?:\(\s*)?['"]([^'"]+\.php)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = reqRe.exec(content)) !== null) {
    const spec = m[1];
    const resolved =
      resolveImportPath(filePath, spec.startsWith('.') ? spec : `./${spec}`, allFiles) ??
      allFiles.find((f) => f.path.endsWith(`/${spec}`) || f.path === spec)?.id ??
      null;
    results.push({
      rawSpecifier: spec,
      resolvedFileId: resolved,
      importedNames: [spec.split('/').pop() ?? spec],
    });
  }
  const useRe = /^\s*use\s+([A-Za-z0-9_\\]+);/gm;
  while ((m = useRe.exec(content)) !== null) {
    const ns = m[1];
    const cls = ns.split('\\').pop() ?? ns;
    const matched = allFiles.find((f) => f.language === 'php' && f.path.endsWith(`${cls}.php`));
    results.push({
      rawSpecifier: ns,
      resolvedFileId: matched?.id ?? null,
      importedNames: [cls],
    });
  }
  return results;
}

function parsePhpSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const phpRe =
    /^([ \t]*)(?:(?:abstract|final|public|protected|private|static)\s+)*(function|class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  let currentClass = '';
  let currentClassEnd = 0;

  let m: RegExpExecArray | null;
  while ((m = phpRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    const indent = m[1].length;
    const kw = m[2];
    const rawName = m[3];

    if (declLine > currentClassEnd) currentClass = '';

    const openRel = content.slice(startIdx).indexOf('{');
    const semiRel = content.slice(startIdx).indexOf(';');
    if (openRel === -1 || (semiRel !== -1 && semiRel < openRel)) continue;

    const openAbs = startIdx + openRel;
    const closeAbs = findMatchingBrace(content, openAbs);
    const endLine = getLineNumberAt(content, closeAbs);
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);

    let kind: SymbolKind = 'function';
    let displayName = rawName;
    if (kw === 'class' || kw === 'trait') {
      kind = 'class';
      currentClass = rawName;
      currentClassEnd = endLine;
    } else if (kw === 'interface') {
      kind = 'interface';
      currentClass = rawName;
      currentClassEnd = endLine;
    } else if (kw === 'enum') {
      kind = 'type';
    } else if (kw === 'function' && indent > 0 && currentClass && declLine <= currentClassEnd) {
      kind = 'method';
      displayName = `${currentClass}.${rawName}`;
    }

    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const header = content.slice(startIdx, openAbs).trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      kind === 'interface' || endLine - docStartLine + 1 <= 4
        ? fullCode
        : `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`;

    nodes.push(
      makeAstNode({
        file,
        name: displayName,
        kind,
        exported: !header.includes('private '),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
        shortName: rawName,
      }),
    );
  }
  return nodes;
}

function parseHtmlImports(filePath: string, content: string, allFiles: CodeFile[]): FileImport[] {
  const results: FileImport[] = [];
  const attrRe = /<(?:script|link)\b[^>]*(?:src|href)=["']([^"']+)["'][^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(content)) !== null) {
    const spec = m[1].split('?')[0];
    if (/^https?:\/\//i.test(spec)) continue;
    const resolved =
      resolveImportPath(filePath, spec.startsWith('.') ? spec : `./${spec}`, allFiles) ??
      allFiles.find((f) => f.path.endsWith(`/${spec.replace(/^\/+/, '')}`) || f.path === spec.replace(/^\/+/, ''))?.id ??
      null;
    results.push({
      rawSpecifier: spec,
      resolvedFileId: resolved,
      importedNames: [spec.split('/').pop() ?? spec],
    });
  }
  return results;
}

function stripJsStringsAndComments(line: string): string {
  let out = '';
  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i];
    const next = line[i + 1];

    // Line comment // -> rest of line is comment
    if (ch === '/' && next === '/') break;

    // Block comment /* ... */ (same-line)
    if (ch === '/' && next === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) i = len;
      else i = end + 2;
      continue;
    }

    // Single / Double / Backtick strings
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      i++;
      while (i < len) {
        if (line[i] === '\\') { i += 2; continue; }
        if (line[i] === quote) { i++; break; }
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

function findHtmlClosingTagLine(lines: string[], startLineIdx: number, tag: string): number {
  if (tag === 'script' || tag === 'style') {
    const closeRawRe = new RegExp(`</${tag}\\s*>`, 'i');
    const firstLine = lines[startLineIdx] ?? '';
    const gtIdx = firstLine.indexOf('>');
    if (gtIdx !== -1 && closeRawRe.test(stripJsStringsAndComments(firstLine.slice(gtIdx + 1)))) {
      return startLineIdx + 1;
    }
    for (let i = startLineIdx + 1; i < lines.length; i++) {
      if (closeRawRe.test(stripJsStringsAndComments(lines[i]))) return i + 1;
    }
    return lines.length;
  }

  const openTagRe = new RegExp(`<${tag}(?:\\s|>)`, 'gi');
  const closeTagRe = new RegExp(`</${tag}\\s*>`, 'gi');
  const selfCloseRe = new RegExp(`<${tag}\\b[^>]*/>`, 'gi');
  let depth = 0;
  let inRawTag: 'script' | 'style' | null = null;
  for (let i = startLineIdx; i < lines.length; i++) {
    const line = lines[i];
    if (inRawTag) {
      if (new RegExp(`</${inRawTag}\\s*>`, 'i').test(stripJsStringsAndComments(line))) {
        inRawTag = null;
      }
      continue;
    }
    const rawOpen = line.match(/<(script|style)(?:\s|>)/i);
    if (rawOpen && i > startLineIdx) {
      const rTag = rawOpen[1].toLowerCase() as 'script' | 'style';
      if (!new RegExp(`</${rTag}\\s*>`, 'i').test(line)) {
        inRawTag = rTag;
      }
      continue;
    }
    const opens = (line.match(openTagRe)?.length ?? 0) - (line.match(selfCloseRe)?.length ?? 0);
    const closes = line.match(closeTagRe)?.length ?? 0;
    depth += opens - closes;
    if (depth <= 0 && i >= startLineIdx) {
      return i + 1;
    }
  }
  return lines.length;
}

function dedentLinesWithMinIndent(rawLines: string[]): string {
  let minDeclIndent = Infinity;
  let minAllIndent = Infinity;
  const declLikeRe = /^\s*(?:export\b|import\b|async\b|function\b|class\b|const\b|let\b|var\b|interface\b|type\b|enum\b|\/\/|\/\*)/;
  for (const l of rawLines) {
    if (!l.trim()) continue;
    const indent = (l.match(/^[ \t]*/) || [''])[0].length;
    if (indent < minAllIndent) minAllIndent = indent;
    if (declLikeRe.test(l) && indent < minDeclIndent) minDeclIndent = indent;
  }
  const minIndent = Number.isFinite(minDeclIndent) ? minDeclIndent : minAllIndent;
  if (!Number.isFinite(minIndent) || minIndent <= 0) return rawLines.join('\n');
  return rawLines
    .map((l) => {
      const ws = (l.match(/^[ \t]*/) || [''])[0].length;
      return l.slice(Math.min(ws, minIndent));
    })
    .join('\n');
}

function parseHtmlSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const covered: Array<[number, number]> = [];
  const isCovered = (ln: number) => covered.some(([s, e]) => ln >= s && ln <= e);

  const tagRe = /^([ \t]*)<(head|header|nav|main|section|article|form|template|footer|script|style|div)(?:\s+([^>]*))?>/i;

  for (let i = 0; i < lines.length; i++) {
    const startLine = i + 1;
    if (isCovered(startLine)) continue;
    const m = lines[i].match(tagRe);
    if (!m) continue;

    const tag = m[2].toLowerCase();
    const attrs = m[3] ?? '';
    const idMatch = attrs.match(/\bid=["']([^"']+)["']/i);
    const classMatch = attrs.match(/\bclass=["']([^"'\s]+)/i);
    // Only extract <div> if it has an explicit id so we don't noise-split layout wrappers
    if (tag === 'div' && !idMatch) continue;
    if (tag === 'script' && /\bsrc=/i.test(attrs)) continue;

    let endLine = findHtmlClosingTagLine(lines, i, tag);
    let lineCount = endLine - startLine + 1;
    if (lineCount < 2) continue;

    // If <head> wraps <style> or <script>, stop <head> before those children so they get extracted cleanly
    if (tag === 'head') {
      const firstEmbeddedIdx = lines.findIndex(
        (l, idx) => idx > i && idx < endLine && /^\s*<(style|script)(?:\s|>)/i.test(l),
      );
      if (firstEmbeddedIdx !== -1) {
        const headMetaEnd = firstEmbeddedIdx;
        if (headMetaEnd - i >= 2) {
          endLine = headMetaEnd;
          lineCount = endLine - startLine + 1;
        } else {
          continue;
        }
      }
    }

    // If <main> or <div#id> wraps finer child landmarks or <script>/<style>, step into children instead of swallowing them
    if (tag === 'main' || tag === 'div') {
      const hasChildLandmarks = lines
        .slice(i + 1, Math.max(i + 1, endLine - 1))
        .some((l) => /^\s*<(section|article|form|template|script|style)(?:\s|>)/i.test(l));
      if (hasChildLandmarks) continue;
    }

    // Inline <script>: parse inner JS/TS symbols and map line numbers back to HTML lines
    if (tag === 'script') {
      covered.push([startLine, endLine]);
      const innerStartIdx = i + 1;
      const innerEndIdx = endLine - 1;
      if (innerEndIdx > innerStartIdx) {
        const innerRawLines = lines.slice(innerStartIdx, innerEndIdx);
        const dedentedInner = dedentLinesWithMinIndent(innerRawLines);
        if (dedentedInner.trim()) {
          const virtualFile: CodeFile = {
            ...file,
            language: 'javascript',
            content: dedentedInner,
            lineCount: innerRawLines.length,
          };
          const jsNodes = parseTsJsSymbols(virtualFile);
          if (jsNodes.length > 0) {
            const lineOffset = innerStartIdx;
            for (const jn of jsNodes) {
              const realStart = jn.startLine + lineOffset;
              const realEnd = Math.min(endLine - 1, jn.endLine + lineOffset);
              const realFull = lines.slice(realStart - 1, realEnd).join('\n');
              nodes.push({
                ...jn,
                id: `${file.id}::${jn.name}@${realStart}`,
                startLine: realStart,
                endLine: realEnd,
                lineCount: Math.max(1, realEnd - realStart + 1),
                fullCode: realFull,
                rawTokens: estimateTokens(realFull),
                mapTokens: estimateTokens(`${file.path}:${realStart} ${jn.kind} ${jn.name}`),
                defStrength: 'parsed',
              });
            }
            continue;
          }
        }
      }
    }

    if (!isCovered(startLine)) covered.push([startLine, endLine]);
    const labelSuffix = idMatch ? `#${idMatch[1]}` : classMatch ? `.${classMatch[1]}` : '';
    const name = `<${tag}${labelSuffix}>`;
    const kind: SymbolKind = tag === 'script' ? 'module' : tag === 'template' ? 'class' : 'type';
    const fullCode = lines.slice(i, endLine).join('\n');
    const folded = Math.max(1, lineCount - 2);
    const skeletonCode =
      lineCount > 5
        ? `${lines[i]}\n  <!-- ... ${folded} lines folded -->\n${lines[endLine - 1] ?? `</${tag}>`}`
        : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: true,
        startLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: '',
        shortName: idMatch?.[1] ?? tag,
      }),
    );
  }

  // Pass 2: Extract embedded code examples from multi-line <pre> / <pre><code> doc blocks as defStrength='fenced'
  const preOpenRe = /^([ \t]*)<pre(?:\s+([^>]*))?>/i;
  for (let i = 0; i < lines.length; i++) {
    const startLine = i + 1;
    if (isCovered(startLine)) continue;
    const pm = lines[i].match(preOpenRe);
    if (!pm) continue;
    const endLine = findHtmlClosingTagLine(lines, i, 'pre');
    if (endLine - startLine + 1 < 2) continue;

    const blockText = lines.slice(i, endLine).join('\n');
    const langMatch = blockText.match(/\bclass=["'][^"']*\b(?:language|lang)-([A-Za-z0-9_+.-]+)/i);
    const fenceLang = mapFenceTagToLanguage(langMatch ? langMatch[1] : '', blockText);
    if (!fenceLang) {
      i = endLine - 1;
      continue;
    }

    // Strip opening <pre...><code...> and closing </code></pre> wrappers while keeping exact line alignment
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
    const dedentedInner = dedentLinesWithMinIndent(rawInnerLines);
    if (dedentedInner.trim()) {
      const virtualFile: CodeFile = {
        ...file,
        language: fenceLang,
        content: dedentedInner,
        lineCount: rawInnerLines.length,
      };
      const innerNodes = extractCodeNodesForLanguage(virtualFile).filter((n) => n.kind !== 'module');
      for (const node of innerNodes) {
        const realStart = i + node.startLine;
        const realEnd = Math.min(endLine, i + node.endLine);
        const realFull = lines.slice(realStart - 1, realEnd).join('\n');
        nodes.push({
          ...node,
          id: `${file.id}::${node.name}@${realStart}`,
          startLine: realStart,
          endLine: realEnd,
          lineCount: Math.max(1, realEnd - realStart + 1),
          fullCode: realFull,
          rawTokens: estimateTokens(realFull),
          mapTokens: estimateTokens(`${file.path}:${realStart} ${node.kind} ${node.name}`),
          defStrength: 'fenced',
        });
      }
    }
    i = endLine - 1;
  }

  nodes.sort((a, b) => a.startLine - b.startLine);
  return nodes;
}

function parseCssSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const ruleRe = /^(@media[^{]+|@keyframes\s+[A-Za-z0-9_-]+|:root|[.#A-Za-z_][^\n{;]{1,64})\{/gm;
  let m: RegExpExecArray | null;
  while ((m = ruleRe.exec(content)) !== null) {
    const startIdx = m.index;
    const startLine = getLineNumberAt(content, startIdx);
    const openAbs = startIdx + m[0].lastIndexOf('{');
    const closeAbs = findMatchingBrace(content, openAbs);
    const endLine = getLineNumberAt(content, closeAbs);
    const fullCode = lines.slice(startLine - 1, endLine).join('\n');
    const selector = m[1].trim().replace(/\s+/g, ' ');
    const folded = Math.max(1, endLine - startLine - 1);
    const skeletonCode =
      endLine - startLine + 1 > 5 ? `${selector} { /* ... ${folded} lines folded */ }` : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name: selector,
        kind: 'type',
        exported: true,
        startLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: '',
      }),
    );
  }
  return nodes;
}

function parseRustSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const rsRe =
    /^(?:pub(?:\([^)]+\))?\s+)?(?:async\s+)?(fn|struct|enum|trait|impl(?:<[^>]+>)?)\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m: RegExpExecArray | null;
  while ((m = rsRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    const openRel = content.slice(startIdx).indexOf('{');
    if (openRel === -1) continue;
    const openAbs = startIdx + openRel;
    const closeAbs = findMatchingBrace(content, openAbs);
    const endLine = getLineNumberAt(content, closeAbs);
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    const kw = m[1];
    const name = m[2];
    const kind: SymbolKind =
      kw === 'fn' ? 'function' : kw === 'trait' ? 'interface' : kw.startsWith('impl') ? 'class' : 'type';
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const header = content.slice(startIdx, openAbs).trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      kind === 'type' || kind === 'interface' || endLine - docStartLine + 1 <= 4
        ? fullCode
        : `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: m[0].startsWith('pub'),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
  }

  // Top-level Rust const / static declarations
  const rsConstRe = /^(?:pub(?:\([^)]+\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)\b/gm;
  while ((m = rsConstRe.exec(content)) !== null) {
    const declLine = getLineNumberAt(content, m.index);
    const endLine = findStatementEndLine(lines, declLine - 1, 'rs') + 1;
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const lineCount = endLine - docStartLine + 1;
    const skeletonCode =
      lineCount <= 8 ? fullCode : `${doc ? doc + '\n' : ''}${lines[declLine - 1]}\n  /* ... ${lineCount - 1} lines folded */`;
    nodes.push(
      makeAstNode({
        file,
        name: m[1],
        kind: 'const',
        exported: m[0].startsWith('pub'),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
  }
  nodes.sort((a, b) => a.startLine - b.startLine);
  return nodes;
}

function findKotlinExprEndLine(lines: string[], startLineOneBased: number): number {
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let seenEq = false;
  for (let i = startLineOneBased - 1; i < lines.length; i++) {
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
      return i + 1;
    }
    if (i - (startLineOneBased - 1) > 40) return i + 1;
  }
  return lines.length;
}

function parseJavaKotlinCSharpSymbols(file: CodeFile): AstSymbolNode[] {
  const { content, path: filePath } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const isKotlin = /\.kts?$/i.test(filePath);
  const modPrefix =
    '(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|sealed|data|open|inner|value|inline|noinline|crossinline|operator|infix|tailrec|suspend|expect|actual|annotation|synchronized|native|default|external|transient|volatile)[ \\t]+)*';
  const declRe = new RegExp(
    `^([ \\t]*)${modPrefix}(?:(class|interface|enum|record|struct|object|fun)|([A-Za-z_][A-Za-z0-9_<>,\\[\\]?.* ]*?[ \\t]+))([A-Za-z_][A-Za-z0-9_]*)[ \\t]*(?:(?:<[^>]+>[ \\t]*)?\\([^;{]*\\))?[^{;\\n]*(\\{|(?:=.*))?$`,
    'gm',
  );
  // Dedicated cleaner matchers per line/signature so multi-line Kotlin declarations work reliably
  const typeDeclRe = new RegExp(
    `^([ \\t]*)${modPrefix}(class|interface|enum|record|struct|object)(?:[ \\t]+([A-Za-z_][A-Za-z0-9_]*))?`,
  );
  const kotlinFunRe = new RegExp(
    `^([ \\t]*)${modPrefix}fun[ \\t]+(?:<[^>]+>[ \\t]+)?(?:[A-Za-z_][A-Za-z0-9_.<>, ?]*\\.)?([A-Za-z_][A-Za-z0-9_]*)[ \\t]*\\(`,
  );
  const javaMethodRe = new RegExp(
    `^([ \\t]*)${modPrefix}(?:<[^>]+>[ \\t]+)?[A-Za-z_][A-Za-z0-9_<>,\\[\\]?]*[ \\t]+([A-Za-z_][A-Za-z0-9_]*)[ \\t]*\\(`,
  );

  
  const typeStack: Array<{ name: string; endLine: number }> = [];
  const lineOffsets: number[] = [];
  let offsetAcc = 0;
  for (let i = 0; i < lines.length; i++) {
    lineOffsets.push(offsetAcc);
    offsetAcc += lines[i].length + 1;
  }

  let skipUntilLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const declLine = i + 1;
    if (declLine <= skipUntilLine) continue;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('@')) {
      continue;
    }

    while (typeStack.length > 0 && declLine > typeStack[typeStack.length - 1].endLine) {
      typeStack.pop();
    }

    let indent = 0;
    let kwOrKind: string | null = null;
    let rawName = '';

    const tm = rawLine.match(typeDeclRe);
    if (tm && !trimmed.startsWith('return ')) {
      indent = tm[1].length;
      kwOrKind = tm[2];
      rawName = tm[3] || (kwOrKind === 'object' ? 'Companion' : '');
    } else if (isKotlin) {
      const km = rawLine.match(kotlinFunRe);
      if (km) {
        indent = km[1].length;
        kwOrKind = 'fun';
        rawName = km[2];
      }
    } else {
      const jm = rawLine.match(javaMethodRe);
      if (jm) {
        indent = jm[1].length;
        kwOrKind = 'method';
        rawName = jm[2];
      }
    }

    if (!kwOrKind || !rawName || CONTROL_FLOW_WORDS.has(kwOrKind) || CONTROL_FLOW_WORDS.has(rawName)) {
      continue;
    }

    const startIdx = lineOffsets[i] + indent;
    const isTypeDecl = ['class', 'interface', 'enum', 'record', 'struct', 'object'].includes(kwOrKind);

    // Find opening '{' or single-expression '=' for Kotlin fun
    let openAbs = -1;
    let isSingleExprKotlin = false;
    let pDepth = 0;
    const scanLimit = Math.min(content.length, startIdx + 1200);
    for (let pos = startIdx; pos < scanLimit; pos++) {
      const ch = content[pos];
      if (ch === '(') pDepth++;
      else if (ch === ')') pDepth = Math.max(0, pDepth - 1);
      else if (ch === '{' && pDepth === 0) {
        openAbs = pos;
        break;
      } else if (ch === ';' && pDepth === 0) {
        break;
      } else if (isKotlin && !isTypeDecl && ch === '=' && content[pos + 1] !== '=' && pDepth === 0) {
        isSingleExprKotlin = true;
        break;
      } else if (!isKotlin && ch === '\n' && pDepth === 0 && !rawLine.includes(')')) {
        // Ignore non-declaration lines
      }
    }

    if (openAbs === -1 && !isSingleExprKotlin) continue;

    const endLine = openAbs !== -1
      ? getLineNumberAt(content, findMatchingBrace(content, openAbs))
      : findKotlinExprEndLine(lines, declLine);
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);

    let kind: SymbolKind = 'function';
    let name = rawName;
    const enclosingType = typeStack.length > 0 ? typeStack[typeStack.length - 1].name : '';

    if (isTypeDecl) {
      kind = kwOrKind === 'interface' ? 'interface' : kwOrKind === 'class' ? 'class' : 'type';
      typeStack.push({ name: rawName, endLine });
    } else if (enclosingType && declLine <= typeStack[typeStack.length - 1].endLine) {
      kind = 'method';
      name = `${enclosingType}.${rawName}`;
    }

    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const header = openAbs !== -1
      ? content.slice(startIdx, openAbs).trim()
      : trimmed;
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      kind === 'interface' || endLine - docStartLine + 1 <= 4 || openAbs === -1
        ? fullCode
        : `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: !rawLine.includes('private '),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
        shortName: rawName,
      }),
    );

    if (!isTypeDecl) {
      skipUntilLine = endLine;
    }
  }
  return nodes;
}

function parseRubySymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(def|class|module)\s+([A-Za-z_][A-Za-z0-9_.:!?]*)/);
    if (!m) continue;
    const baseIndent = m[1].length;
    const kw = m[2];
    const name = m[3];
    const declLine = i + 1;
    let endLine = declLine;
    for (let j = i + 1; j < lines.length; j++) {
      const endM = lines[j].match(/^(\s*)end\b/);
      if (endM && endM[1].length <= baseIndent) {
        endLine = j + 1;
        break;
      }
      endLine = j + 1;
    }
    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const kind: SymbolKind = kw === 'def' ? 'function' : kw === 'class' ? 'class' : 'module';
    const skeletonCode =
      endLine - docStartLine + 1 > 4
        ? `${doc ? doc + '\n' : ''}${lines[i]}\n${m[1]}  # ... ${endLine - declLine - 1} lines folded\n${m[1]}end`
        : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: !name.startsWith('_'),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
  }
  return nodes;
}

function parseSqlSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const sqlRe =
    /^CREATE\s+(?:OR\s+REPLACE\s+)?(TABLE|VIEW|FUNCTION|PROCEDURE|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_."`]+)/gim;
  let prevEndLine = 0;
  let m: RegExpExecArray | null;
  while ((m = sqlRe.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    const semiRel = content.slice(startIdx).indexOf(';');
    const endAbs = semiRel !== -1 ? startIdx + semiRel : content.length - 1;
    const endLine = getLineNumberAt(content, endAbs);
    const leading = extractLeadingDoc(lines, declLine);
    const actualStartLine = leading.docStartLine > prevEndLine ? leading.docStartLine : declLine;
    const doc = actualStartLine === leading.docStartLine ? leading.doc : '';

    const fullCode = lines.slice(actualStartLine - 1, endLine).join('\n');
    const objType = m[1].toUpperCase();
    const name = m[2].replace(/["`]/g, '');
    const kind: SymbolKind = objType === 'FUNCTION' || objType === 'PROCEDURE' ? 'function' : 'type';
    const skeletonCode =
      endLine - actualStartLine + 1 > 6
        ? `${doc ? doc + '\n' : ''}${lines[declLine - 1]}\n  -- ... ${endLine - declLine} lines folded`
        : fullCode;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: true,
        startLine: actualStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );
    prevEndLine = endLine;
  }
  return nodes;
}

/**
 * Generic fallback parser for languages without a dedicated parser (Lua, Scala, Dart, Zig,
 * Elixir, shell scripts, …). Recognizes keyword-based declarations (`fn` / `func` / `def` /
 * `class` / `struct` / …), shell-style `name() {` blocks, and C-style `type name(args) {`
 * definitions, then slices them with the shared brace/end matching helpers. Files without
 * any recognizable structure fall through to the whole-file module fallback in
 * parseWorkspaceFiles.
 */
const GENERIC_DECL_RE =
  /^[ \t]*(?:(?:pub(?:\([^)]*\))?|public|private|protected|internal|static|final|abstract|override|virtual|async|local|export|global|sealed|open|data|suspend|mutating)[ \t]+)*(fn|func|function|fun|def|sub|proc|procedure|macro|class|struct|interface|trait|impl|enum|object|record|actor|extension|module|namespace)[ \t]+([A-Za-z_][A-Za-z0-9_.:]*)/gm;

const GENERIC_KEYWORD_KIND: Record<string, SymbolKind> = {
  fn: 'function',
  func: 'function',
  function: 'function',
  fun: 'function',
  def: 'function',
  sub: 'function',
  proc: 'function',
  procedure: 'function',
  macro: 'function',
  class: 'class',
  struct: 'type',
  interface: 'interface',
  trait: 'interface',
  impl: 'class',
  enum: 'type',
  object: 'class',
  record: 'class',
  actor: 'class',
  extension: 'class',
  module: 'module',
  namespace: 'module',
};

const GENERIC_COMMENT_PREFIXES = ['//', '#', '--', '/*', '*', ';', '<!--'];

// Zig-style container: `pub const Config = struct { ... }`
const GENERIC_ZIG_TYPE_RE =
  /^[ \t]*(?:pub[ \t]+)?const[ \t]+([A-Za-z_][A-Za-z0-9_.:]*)[ \t]*=[ \t]*(?:packed[ \t]+)?(?:struct|enum|union|error)[ \t]*\{/gm;

// Inner-declaration matchers used for method extraction inside large containers
const GENERIC_INNER_KEYWORD_RE =
  /^[ \t]*(?:(?:pub(?:\([^)]*\))?|public|private|protected|internal|static|final|abstract|override|virtual|async|local|export|global|sealed|open|data|suspend|mutating)[ \t]+)*(fn|func|function|fun|def|sub|proc|procedure)[ \t]+([A-Za-z_][A-Za-z0-9_.:]*)/;
const GENERIC_INNER_CSTYLE_RE =
  /^[ \t]*[A-Za-z_][A-Za-z0-9_<>:*,[\] &]*?[ \t]+([A-Za-z_~][A-Za-z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*(?:const[ \t]*)?(?:noexcept[ \t]*)?\{/;

function isCommentLine(trimmed: string): boolean {
  return GENERIC_COMMENT_PREFIXES.some((p) => trimmed.startsWith(p));
}

/** Finds the absolute index of the opening `{` for a declaration, searching only the decl line and the next two lines. */
function findNearbyBrace(content: string, startIdx: number): number {
  let searchEnd = startIdx;
  for (let k = 0; k < 3 && searchEnd < content.length; k++) {
    const nl = content.indexOf('\n', searchEnd);
    searchEnd = nl === -1 ? content.length : nl + 1;
  }
  const rel = content.slice(startIdx, searchEnd).indexOf('{');
  return rel === -1 ? -1 : startIdx + rel;
}

function parseGenericSymbols(file: CodeFile): AstSymbolNode[] {
  const { content } = file;
  const lines = content.split('\n');
  const nodes: AstSymbolNode[] = [];
  const covered: Array<[number, number]> = [];
  const isCovered = (ln: number) => covered.some(([s, e]) => ln >= s && ln <= e);
  const hasEndTerminators = /^[ \t]*end\b/m.test(content);

  const pushDecl = (name: string, kind: SymbolKind, declLine: number, startIdx: number, braceAbs: number, isBraceMode: boolean) => {
    const lineText = lines[declLine - 1] ?? '';
    const indent = lineText.length - lineText.trimStart().length;
    const indentStr = lineText.slice(0, indent);

    let endLine: number;
    if (isBraceMode) {
      const closeAbs = findMatchingBrace(content, braceAbs);
      endLine = getLineNumberAt(content, closeAbs);
    } else {
      endLine = lines.length;
      for (let j = declLine; j < lines.length; j++) {
        const endM = lines[j].match(/^[ \t]*end\b/);
        if (endM && lines[j].length - lines[j].trimStart().length <= indent) {
          endLine = j + 1;
          break;
        }
      }
    }

    const { doc, docStartLine } = extractLeadingDoc(lines, declLine);
    covered.push([docStartLine, endLine]);
    const fullCode = lines.slice(docStartLine - 1, endLine).join('\n');
    const lineCount = endLine - docStartLine + 1;
    const header = isBraceMode ? content.slice(startIdx, braceAbs).trim() : lineText.trim();
    const folded = Math.max(1, endLine - declLine - 1);
    const skeletonCode =
      lineCount <= 4
        ? fullCode
        : isBraceMode
          ? `${doc ? doc + '\n' : ''}${header} { /* ... ${folded} lines folded */ }`
          : `${lineText}\n${indentStr}  # ... ${folded} lines folded\n${indentStr}end`;

    nodes.push(
      makeAstNode({
        file,
        name,
        kind,
        exported: !header.includes('private') && !name.startsWith('_'),
        startLine: docStartLine,
        endLine,
        fullCode,
        skeletonCode,
        docComment: doc,
      }),
    );

    // Extract methods from containers (class/object/impl/struct bodies) so
    // inner declarations are still individually addressable, mirroring the
    // dedicated TS/JS class slicing behavior.
    if (isBraceMode && lineCount > 4 && (kind === 'class' || kind === 'type' || kind === 'module')) {
      const bodyStartLine = getLineNumberAt(content, braceAbs) + 1;
      for (let ln = bodyStartLine; ln < endLine; ln++) {
        const rawLine = lines[ln - 1] ?? '';
        const rawTrim = rawLine.trim();
        if (!rawTrim || isCommentLine(rawTrim)) continue;

        const kwMatch = rawLine.match(GENERIC_INNER_KEYWORD_RE);
        const cMatch = kwMatch ? null : rawLine.match(GENERIC_INNER_CSTYLE_RE);
        const innerName = kwMatch ? kwMatch[2] : cMatch ? cMatch[1] : null;
        if (!innerName || CONTROL_FLOW_WORDS.has(innerName)) continue;

        const lineOffsetAbs = lines.slice(0, ln - 1).join('\n').length + (ln > 1 ? 1 : 0);
        const innerBraceRel = content.slice(lineOffsetAbs).indexOf('{');
        if (innerBraceRel === -1) continue;
        const innerBraceAbs = lineOffsetAbs + innerBraceRel;
        const innerEndAbs = findMatchingBrace(content, innerBraceAbs);
        const innerEndLine = getLineNumberAt(content, innerEndAbs);
        if (innerEndLine >= endLine || innerEndLine - ln < 3) continue;

        covered.push([ln, innerEndLine]);
        const innerFull = lines.slice(ln - 1, innerEndLine).join('\n');
        const innerHeader = content.slice(lineOffsetAbs, innerBraceAbs).trim();
        const innerFolded = Math.max(1, innerEndLine - ln - 1);
        const innerSkel =
          innerEndLine - ln + 1 <= 4
            ? innerFull
            : `${innerHeader} { /* ... ${innerFolded} lines folded */ }`;

        nodes.push(
          makeAstNode({
            file,
            name: `${name}.${innerName}`,
            qualifiedName: `${name}.${innerName}`,
            kind: 'method',
            exported: !innerHeader.includes('private'),
            startLine: ln,
            endLine: innerEndLine,
            fullCode: innerFull,
            skeletonCode: innerSkel,
            docComment: '',
            shortName: innerName,
          }),
        );
        ln = innerEndLine - 1;
      }
    }
  };

  // 1. Keyword-based declarations (most dynamic & brace-less languages)
  let m: RegExpExecArray | null;
  while ((m = GENERIC_DECL_RE.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    if (isCovered(declLine)) continue;
    const trimmed = (lines[declLine - 1] ?? '').trim();
    if (isCommentLine(trimmed)) continue;
    if (CONTROL_FLOW_WORDS.has(m[2])) continue;

    const braceAbs = findNearbyBrace(content, startIdx);
    if (braceAbs === -1 && !hasEndTerminators) continue;
    pushDecl(m[2], GENERIC_KEYWORD_KIND[m[1]] ?? 'function', declLine, startIdx, braceAbs, braceAbs !== -1);
  }

  // 1b. Zig-style containers: `pub const Config = struct { ... }`
  while ((m = GENERIC_ZIG_TYPE_RE.exec(content)) !== null) {
    const startIdx = m.index;
    const declLine = getLineNumberAt(content, startIdx);
    if (isCovered(declLine)) continue;
    const trimmed = (lines[declLine - 1] ?? '').trim();
    if (isCommentLine(trimmed)) continue;
    pushDecl(m[1], 'type', declLine, startIdx, startIdx + m[0].lastIndexOf('{'), true);
  }

  // 2. Fallbacks for files without keyword declarations
  if (nodes.length === 0) {
    // Shell-style: name() { ... }
    const shellRe = /^[ \t]*([A-Za-z_][A-Za-z0-9_-]*)[ \t]*\(\)[ \t]*\{/gm;
    while ((m = shellRe.exec(content)) !== null) {
      const declLine = getLineNumberAt(content, m.index);
      if (isCovered(declLine)) continue;
      if (CONTROL_FLOW_WORDS.has(m[1])) continue;
      pushDecl(m[1], 'function', declLine, m.index, m.index + m[0].lastIndexOf('{'), true);
    }
  }

  // 3. C-style: return_type name(args) { ... } (Dart, Vala, generic C-like languages).
  // Runs unconditionally; isCovered() dedupes against keyword / container matches.
  {
    const cStyleRe =
      /^[ \t]*([A-Za-z_][A-Za-z0-9_<>:*,[\] &]*?)[ \t]+([A-Za-z_~][A-Za-z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*(?:const[ \t]*)?(?:noexcept[ \t]*)?\{/gm;
    while ((m = cStyleRe.exec(content)) !== null) {
      const declLine = getLineNumberAt(content, m.index);
      if (isCovered(declLine)) continue;
      if (CONTROL_FLOW_WORDS.has(m[2])) continue;
      pushDecl(m[2], 'function', declLine, m.index, m.index + m[0].lastIndexOf('{'), true);
    }
  }

  return nodes;
}

function resolveImportPath(fromPath: string, spec: string, allFiles: CodeFile[]): string | null {
  if (!spec.startsWith('.')) return null;
  const fromParts = fromPath.split('/').slice(0, -1);
  const specParts = spec.split('/');
  const stack = [...fromParts];
  for (const part of specParts) {
    if (part === '.' || part === '') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  const base = stack.join('/');
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    `${base}/index.js`,
  ];
  for (const cand of candidates) {
    const found = allFiles.find((f) => f.path === cand || f.path.endsWith(`/${cand}`));
    if (found) return found.id;
  }
  return null;
}

const DOC_FILE_EXT_RE = /\.(md|mdx|markdown|rst|adoc|asciidoc)$/i;
const CONFIG_FILE_EXT_RE = /\.(json|jsonc|json5|yaml|yml|toml|ini|cfg|conf|xml|properties|txt)$/i;
const SKIP_FENCE_TAGS = new Set([
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'xml', 'properties',
  'text', 'txt', 'plain', 'plaintext', 'markdown', 'md', 'mdx', 'diff', 'patch', 'console',
  'terminal', 'mermaid', 'csv', 'tsv', 'env', 'http', 'graphql', 'gql', 'css', 'scss', 'less', 'html',
]);

function mapFenceTagToLanguage(rawTag: string, innerCode: string): SupportedLanguage | null {
  const tag = rawTag.trim().toLowerCase();
  if (tag && SKIP_FENCE_TAGS.has(tag)) return null;
  if (tag === 'ts' || tag === 'typescript' || tag === 'tsx' || tag === 'mts' || tag === 'cts') return 'typescript';
  if (tag === 'js' || tag === 'javascript' || tag === 'jsx' || tag === 'mjs' || tag === 'cjs') return 'javascript';
  if (tag === 'py' || tag === 'python' || tag === 'python3' || tag === 'pyw') return 'python';
  if (tag === 'go' || tag === 'golang') return 'go';
  if (tag === 'rs' || tag === 'rust') return 'rust';
  if (tag === 'java' || tag === 'kt' || tag === 'kts' || tag === 'kotlin') return 'java';
  if (tag === 'cs' || tag === 'csharp' || tag === 'c#') return 'csharp';
  if (tag === 'cpp' || tag === 'c++' || tag === 'cc' || tag === 'cxx' || tag === 'hpp') return 'cpp';
  if (tag === 'c' || tag === 'h') return 'c';
  if (tag === 'swift') return 'swift';
  if (tag === 'php') return 'php';
  if (tag === 'rb' || tag === 'ruby') return 'ruby';
  if (tag === 'sql') return 'sql';
  if (tag === 'bash' || tag === 'sh' || tag === 'shell' || tag === 'zsh') return 'other';
  if (tag) return 'other';

  // Untagged fence: infer code language conservatively
  if (/^\s*(?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\(/m.test(innerCode)) return 'python';
  if (/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+[A-Za-z_]/m.test(innerCode)) return 'rust';
  if (/^\s*func\s+(?:\([^)]+\)\s+)?[A-Za-z_]/m.test(innerCode)) return 'go';
  return 'typescript';
}

function extractCodeNodesForLanguage(file: CodeFile): AstSymbolNode[] {
  if (file.language === 'typescript' || file.language === 'javascript') return parseTsJsSymbols(file);
  if (file.language === 'python') return parsePythonSymbols(file);
  if (file.language === 'go') return parseGoSymbols(file);
  if (file.language === 'c' || file.language === 'cpp') return parseCCppSymbols(file);
  if (file.language === 'swift') return parseSwiftSymbols(file);
  if (file.language === 'php') return parsePhpSymbols(file);
  if (file.language === 'html') return parseHtmlSymbols(file);
  if (file.language === 'css') return parseCssSymbols(file);
  if (file.language === 'rust') return parseRustSymbols(file);
  if (file.language === 'java' || file.language === 'csharp') return parseJavaKotlinCSharpSymbols(file);
  if (file.language === 'ruby') return parseRubySymbols(file);
  if (file.language === 'sql') return parseSqlSymbols(file);
  return parseGenericSymbols(file);
}

function parseMarkdownDocNodes(file: CodeFile): AstSymbolNode[] {
  const lines = file.content.replace(/\r\n/g, '\n').split('\n');
  const fencedNodes: AstSymbolNode[] = [];
  const openRe = /^[ \t]{0,3}(`{3,}|~{3,})([A-Za-z0-9_+.-]*)/;

  let i = 0;
  while (i < lines.length) {
    const om = lines[i].match(openRe);
    if (!om) {
      i++;
      continue;
    }
    const fenceChar = om[1][0];
    const fenceLen = om[1].length;
    const rawTag = om[2] ?? '';
    const closeRe = new RegExp(`^[ \\t]{0,3}${fenceChar}{${fenceLen},}\\s*$`);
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
    const dedentedInner = dedentLinesWithMinIndent(innerRawLines);
    const lang = mapFenceTagToLanguage(rawTag, dedentedInner);
    if (lang && dedentedInner.trim()) {
      const virtualFile: CodeFile = {
        ...file,
        language: lang,
        content: dedentedInner,
        lineCount: innerRawLines.length,
      };
      const extracted = extractCodeNodesForLanguage(virtualFile).filter((n) => n.kind !== 'module');
      for (const node of extracted) {
        const realStart = innerStartIdx + node.startLine;
        const realEnd = Math.min(closeIdx, innerStartIdx + node.endLine);
        const realFull = lines.slice(realStart - 1, realEnd).join('\n');
        fencedNodes.push({
          ...node,
          id: `${file.id}::${node.name}@${realStart}`,
          startLine: realStart,
          endLine: realEnd,
          lineCount: Math.max(1, realEnd - realStart + 1),
          fullCode: realFull,
          rawTokens: estimateTokens(realFull),
          mapTokens: estimateTokens(`${file.path}:${realStart} ${node.kind} ${node.name}`),
          defStrength: 'fenced',
        });
      }
    }
    i = closeIdx + 1;
  }

  // Always include the whole-document module node so natural-language queries & doc windowing still work
  const previewSkeleton =
    lines.length > 16
      ? `${lines.slice(0, 8).join('\n')}\n// ... ${lines.length - 8} lines folded`
      : file.content;
  const moduleNode: AstSymbolNode = {
    id: `${file.id}::module@1`,
    fileId: file.id,
    filePath: file.path,
    name: file.path.split('/').pop() ?? file.path,
    qualifiedName: file.path,
    kind: 'module',
    exported: true,
    startLine: 1,
    endLine: file.lineCount,
    lineCount: file.lineCount,
    fullCode: file.content,
    skeletonCode: previewSkeleton,
    rawTokens: file.rawTokens,
    skeletonTokens: estimateTokens(previewSkeleton),
    mapTokens: estimateTokens(`${file.path} (${file.lineCount} lines)`),
    docComment: '',
    referencedIdentifiers: extractIdentifiers(file.content, ''),
  };

  return [...fencedNodes, moduleNode].sort((a, b) => a.startLine - b.startLine);
}

export interface CachedParsedFile {
  file: CodeFile;
  nodes: AstSymbolNode[];
  imports: FileImport[];
}

export interface ParseWorkspaceOptions {
  query?: string;
  singleFileOutline?: boolean;
  parsedFileCache?: Map<string, CachedParsedFile>;
}

function parseSingleFile(
  file: CodeFile,
  allFiles: CodeFile[],
  cache?: Map<string, CachedParsedFile>,
): { nodes: AstSymbolNode[]; imports: FileImport[] } {
  const cached = cache?.get(file.path);
  if (cached && cached.file.content === file.content && cached.file.id === file.id) {
    return { nodes: cached.nodes, imports: cached.imports };
  }

  let extracted: AstSymbolNode[] = [];
  let imports: FileImport[] = [];

  if (DOC_FILE_EXT_RE.test(file.path)) {
    imports = [];
    extracted = parseMarkdownDocNodes(file);
  } else if (CONFIG_FILE_EXT_RE.test(file.path)) {
    imports = [];
    extracted = [];
  } else if (file.language === 'typescript' || file.language === 'javascript') {
    imports = parseTsJsImports(file.content).map((imp) => ({
      ...imp,
      resolvedFileId: resolveImportPath(file.path, imp.rawSpecifier, allFiles),
    }));
    extracted = parseTsJsSymbols(file);
  } else if (file.language === 'python') {
    imports = parsePythonImports(file.content, allFiles);
    extracted = parsePythonSymbols(file);
  } else if (file.language === 'go') {
    imports = parseGoImports(file.content, allFiles);
    extracted = parseGoSymbols(file);
  } else if (file.language === 'c' || file.language === 'cpp') {
    imports = parseCIncludes(file.path, file.content, allFiles);
    extracted = parseCCppSymbols(file);
  } else if (file.language === 'swift') {
    imports = [];
    extracted = parseSwiftSymbols(file);
  } else if (file.language === 'php') {
    imports = parsePhpImports(file.path, file.content, allFiles);
    extracted = parsePhpSymbols(file);
  } else if (file.language === 'html') {
    imports = parseHtmlImports(file.path, file.content, allFiles);
    extracted = parseHtmlSymbols(file);
  } else {
    imports = [];
    extracted = extractCodeNodesForLanguage(file);
  }

  // Tag all structural non-module nodes from real code parsers as 'parsed' unless already marked 'fenced'
  for (const node of extracted) {
    if (node.kind !== 'module' && !node.defStrength) {
      node.defStrength = 'parsed';
    }
  }

  // Fallback: if a file has no extracted top-level symbols, represent the file itself as a module node
  if (extracted.length === 0) {
    const lines = file.content.split('\n');
    const previewSkeleton =
      lines.length > 16
        ? `${lines.slice(0, 8).join('\n')}\n// ... ${lines.length - 8} lines folded`
        : file.content;
    extracted.push({
      id: `${file.id}::module@1`,
      fileId: file.id,
      filePath: file.path,
      name: file.path.split('/').pop() ?? file.path,
      qualifiedName: file.path,
      kind: 'module',
      exported: true,
      startLine: 1,
      endLine: file.lineCount,
      lineCount: file.lineCount,
      fullCode: file.content,
      skeletonCode: previewSkeleton,
      rawTokens: file.rawTokens,
      skeletonTokens: estimateTokens(previewSkeleton),
      mapTokens: estimateTokens(`${file.path} (${file.lineCount} lines)`),
      docComment: '',
      referencedIdentifiers: extractIdentifiers(file.content, ''),
    });
  }

  cache?.set(file.path, { file, nodes: extracted, imports });
  return { nodes: extracted, imports };
}

export function parseWorkspaceFiles(
  rawFiles: Array<{ path: string; content: string }>,
  options?: ParseWorkspaceOptions,
): ParsedWorkspace {
  const files: CodeFile[] = rawFiles.map((rf, idx) => {
    const cleanPath = rf.path.replace(/^\/+/, '');
    const lines = rf.content.split('\n').length;
    const rawTokens = estimateTokens(rf.content);
    return {
      id: `file_${idx}_${cleanPath.replace(/[^a-zA-Z0-9]/g, '_')}`,
      path: cleanPath,
      language: detectLanguage(cleanPath),
      content: rf.content,
      lineCount: lines,
      rawTokens,
      isOversized: lines >= 220 || rawTokens >= 1800,
    };
  });

  const nodes: AstSymbolNode[] = [];
  const fileImports: Record<string, FileImport[]> = {};
  const cache = options?.parsedFileCache ?? new Map<string, CachedParsedFile>();
  const trimmedQuery = String(options?.query || '').trim();
  const shouldPrefilter = Boolean(trimmedQuery) && !options?.singleFileOutline && files.length > 1;

  let parsedFiles: CodeFile[] = files;
  let prefilterMeta: ParsedWorkspace['prefilterMeta'];

  if (shouldPrefilter) {
    const { candidates, fallbackToAll } = prefilterFilesByQuery(files, trimmedQuery);
    const fileById = new Map(files.map((f) => [f.id, f]));
    const parsedFileIds = new Set<string>();
    const candidateParsed: CodeFile[] = [];

    // Stage 2a: Parse prefiltered candidates
    for (const file of candidates) {
      const parsed = parseSingleFile(file, files, cache);
      fileImports[file.id] = parsed.imports;
      nodes.push(...parsed.nodes);
      parsedFileIds.add(file.id);
      candidateParsed.push(file);
    }

    // Stage 2b: Lazily parse 1-hop imported / same-package Go neighbor files on demand
    const neighborIds = new Set<string>();
    for (const file of candidateParsed) {
      for (const imp of fileImports[file.id] ?? []) {
        if (imp.resolvedFileId && !parsedFileIds.has(imp.resolvedFileId)) {
          neighborIds.add(imp.resolvedFileId);
        }
      }
      if (file.path.endsWith('.go')) {
        const dir = file.path.split('/').slice(0, -1).join('/');
        for (const other of files) {
          if (
            other.id !== file.id &&
            !parsedFileIds.has(other.id) &&
            other.path.endsWith('.go') &&
            other.path.split('/').slice(0, -1).join('/') === dir
          ) {
            neighborIds.add(other.id);
          }
        }
      }
    }

    const lazyNeighbors: CodeFile[] = [];
    for (const nId of neighborIds) {
      const nFile = fileById.get(nId);
      if (!nFile) continue;
      const parsed = parseSingleFile(nFile, files, cache);
      fileImports[nFile.id] = parsed.imports;
      nodes.push(...parsed.nodes);
      parsedFileIds.add(nFile.id);
      lazyNeighbors.push(nFile);
    }

    parsedFiles = [...candidateParsed, ...lazyNeighbors];
    prefilterMeta = {
      totalFiles: files.length,
      prefilteredFiles: candidates.length,
      lazyParsedFiles: parsedFiles.length,
      fallbackToAll,
    };
  } else {
    for (const file of files) {
      const parsed = parseSingleFile(file, files, cache);
      fileImports[file.id] = parsed.imports;
      nodes.push(...parsed.nodes);
    }
  }

  // Build symbol-level & cross-file dependency edges
  const edges: DependencyEdge[] = [];
  const edgeKeys = new Set<string>();
  const nodesByName = new Map<string, AstSymbolNode[]>();

  for (const node of nodes) {
    // Index by plain name, method suffix, and individual constant names inside grouped blocks
    const rawShort = node.name.includes('.') ? node.name.split('.').pop()! : node.name;
    const namesToIndex =
      node.kind === 'const' && rawShort.includes(',')
        ? rawShort.split(',').map((s) => s.trim()).filter(Boolean)
        : [rawShort];
    for (const shortName of namesToIndex) {
      const list = nodesByName.get(shortName) ?? [];
      list.push(node);
      nodesByName.set(shortName, list);
    }
  }

  for (const src of nodes) {
    const importsForFile = fileImports[src.fileId] ?? [];
    const importedFileIds = new Set(
      importsForFile.map((i) => i.resolvedFileId).filter(Boolean) as string[],
    );

    for (const refId of src.referencedIdentifiers) {
      const candidates = nodesByName.get(refId);
      if (!candidates) continue;

      for (const target of candidates) {
        if (target.id === src.id) continue;
        // Avoid parent class <-> own method noise
        if (
          src.fileId === target.fileId &&
          ((src.kind === 'class' && target.kind === 'method' && target.name.startsWith(`${src.name}.`)) ||
            (target.kind === 'class' && src.kind === 'method' && src.name.startsWith(`${target.name}.`)))
        ) {
          continue;
        }

        const sameFile = src.fileId === target.fileId;
        const srcDir = src.filePath.split('/').slice(0, -1).join('/');
        const dstDir = target.filePath.split('/').slice(0, -1).join('/');
        const sameGoPkg =
          src.filePath.endsWith('.go') &&
          target.filePath.endsWith('.go') &&
          srcDir === dstDir &&
          src.fileId !== target.fileId;
        const explicitlyImported = importedFileIds.has(target.fileId) || sameGoPkg;

        if (sameFile || explicitlyImported) {
          const edgeKind = sameFile ? 'intra-file' : 'calls';
          const key = `${src.id}->${target.id}`;
          if (!edgeKeys.has(key)) {
            edgeKeys.add(key);
            edges.push({
              id: key,
              sourceNodeId: src.id,
              targetNodeId: target.id,
              sourceFileId: src.fileId,
              targetFileId: target.fileId,
              kind: edgeKind,
              weight: sameFile ? 2 : 3,
            });
          }
        }
      }
    }
  }

  // Ensure file-level imports without direct function call match still create an import edge to the primary symbol
  for (const file of parsedFiles) {
    const srcPrimary = nodes.find((n) => n.fileId === file.id);
    if (!srcPrimary) continue;
    for (const imp of fileImports[file.id] ?? []) {
      if (!imp.resolvedFileId) continue;
      const targetNodes = nodes.filter((n) => n.fileId === imp.resolvedFileId);
      for (const impName of imp.importedNames) {
        const matchedTarget = targetNodes.find((t) => t.name === impName) ?? targetNodes[0];
        if (!matchedTarget) continue;
        const key = `${srcPrimary.id}->${matchedTarget.id}`;
        if (!edgeKeys.has(key)) {
          edgeKeys.add(key);
          edges.push({
            id: key,
            sourceNodeId: srcPrimary.id,
            targetNodeId: matchedTarget.id,
            sourceFileId: file.id,
            targetFileId: imp.resolvedFileId,
            kind: 'import',
            weight: 1,
          });
        }
      }
    }
  }

  const totalRawTokens = files.reduce((acc, f) => acc + f.rawTokens, 0);
  const totalLines = files.reduce((acc, f) => acc + f.lineCount, 0);

  return {
    files,
    nodes,
    edges,
    fileImports,
    totalRawTokens,
    totalLines,
    ...(prefilterMeta ? { prefilterMeta } : {}),
  };
}
