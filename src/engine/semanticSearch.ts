import { getMessages, Locale } from '../i18n';
import { AstSymbolNode, ComputedNodePlan, DependencyEdge } from '../types/context';
import {
  classifyFileRole,
  computeSaturatedTf,
  countOccurrences,
  doesQueryNameDataFile,
  doesQueryWantResourceFiles,
  extractCodeAndStringChannels,
  extractNormalizedQueryTokens,
  isResourceOrCatalogFile,
  splitIdentifierWords,
  SYNTAX_NOISE_WORDS,
} from './scoringUtils';

export interface SemanticMatchInfo {
  nodeId: string;
  score: number;
  kind: 'name' | 'variable' | 'behavior' | 'fuzzy' | 'structure';
  reasonLabel: string;
  matchedTerm?: string;
}

const MULTILINGUAL_GLUE_PATTERN =
  /為什麼|为什么|怎麼樣|怎么样|怎麼|怎么|如何|請幫我|请帮我|幫我|帮我|請問|请问|修改|更改|調整|调整|一下|什麼|什么|這個|这个|那個|那个|哪裡|哪里|處理|邏輯|功能|程式|負責|相關|流程|[的了嗎呢啊吧著着過把被給跟與及做這那]|ですか|ますか|について|どのように|どうして|なぜ|ください|お願い|해주세요|하세요|입니다|습니다|어떻게|무엇/gu;

const UNSEGMENTED_SCRIPT_CHUNK_RE =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]{2,}|[\u3040-\u309f]{2,}|[\u30a0-\u30ff\uff66-\uff9f]{2,}|[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]{2,}|[\u0e00-\u0e7f]{2,}/gu;

/**
 * Computes subsequence / character-overlap similarity in [0, 1] for fuzzy typo matching.
 */
function fuzzySubsequenceScore(haystack: string, needle: string): number {
  if (!haystack || !needle || needle.length < 3) return 0;
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  if (h.includes(n)) return 1;

  let hi = 0;
  let ni = 0;
  let consecutive = 0;
  let maxConsecutive = 0;

  while (hi < h.length && ni < n.length) {
    if (h[hi] === n[ni]) {
      ni += 1;
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 0;
    }
    hi += 1;
  }

  if (ni < n.length) return 0;
  const compactness = n.length / Math.max(n.length, h.length);
  const streakRatio = maxConsecutive / n.length;
  return Math.min(0.95, 0.45 * compactness + 0.55 * streakRatio);
}

function extractCommentsFromCode(code: string): string {
  const blockComments = code.match(/\/\*[\s\S]*?\*\//g) ?? [];
  const lineComments = code.match(/(?:\/\/|#)[^\n]*/g) ?? [];
  return [...blockComments, ...lineComments].join(' ').toLowerCase();
}

function extractQueryIntent(rawQuery: string): {
  rawLower: string;
  asciiTerms: string[];
  cjkPhrases: string[];
  expandedTerms: string[];
  wantsResourceFiles: boolean;
} {
  const rawLower = rawQuery.trim().toLowerCase();
  if (!rawLower) {
    return { rawLower: '', asciiTerms: [], cjkPhrases: [], expandedTerms: [], wantsResourceFiles: false };
  }

  const normalized = extractNormalizedQueryTokens(rawQuery);
  const nonSyntaxWords = normalized.filter((t) => !SYNTAX_NOISE_WORDS.has(t));
  const asciiTerms = (nonSyntaxWords.length > 0 ? nonSyntaxWords : normalized).filter(
    (t) => !/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0e00-\u0e7f]/.test(t),
  );

  const strippedMultilingual = rawLower.replace(MULTILINGUAL_GLUE_PATTERN, ' ');
  const cjkPhrases = Array.from(
    new Set(
      (strippedMultilingual.match(UNSEGMENTED_SCRIPT_CHUNK_RE) ?? []).flatMap((chunk) => {
        if (chunk.length <= 2) return [chunk];
        const grams = [chunk];
        for (let i = 0; i <= chunk.length - 2; i++) {
          grams.push(chunk.slice(i, i + 2));
        }
        return grams;
      }),
    ),
  );

  return {
    rawLower,
    asciiTerms,
    cjkPhrases,
    expandedTerms: [],
    wantsResourceFiles: doesQueryWantResourceFiles(rawQuery),
  };
}

function scoreSingleNode(
  node: AstSymbolNode,
  intent: ReturnType<typeof extractQueryIntent>,
  eng: ReturnType<typeof getMessages>['engine'],
): SemanticMatchInfo | null {
  const { rawLower, asciiTerms, cjkPhrases, expandedTerms, wantsResourceFiles } = intent;
  const nameLower = node.name.toLowerCase();
  const qualifiedLower = node.qualifiedName.toLowerCase();
  const pathLower = node.filePath.toLowerCase();
  const fileBaseName = pathLower.split('/').pop() ?? pathLower;
  const fileStem = fileBaseName.replace(/\.[^.]+$/, '');
  const fileNameWords = splitIdentifierWords(fileStem);
  const docLower = node.docComment.toLowerCase();
  const isPlainOrDoc = /\.(json|jsonc|json5|yaml|yml|toml|ini|cfg|conf|xml|properties|txt|md|mdx|markdown|rst|adoc|asciidoc|html?|xhtml)$/i.test(
    pathLower,
  );
  const { codeOnlyLower, stringOnlyLower, commentOnlyLower } = extractCodeAndStringChannels(
    node.fullCode,
    isPlainOrDoc,
    node.filePath,
  );
  const combinedCommentLower = commentOnlyLower || extractCommentsFromCode(node.fullCode);
  const bodyLower = node.fullCode.toLowerCase();
  const nameWords = splitIdentifierWords(node.name);

  let score = 0;
  let kind: SemanticMatchInfo['kind'] = 'behavior';
  let reasonLabel = '';
  let matchedTerm: string | undefined;

  // 1. Direct name / qualifiedName / filePath match
  if (node.kind !== 'module' && nameLower === rawLower) {
    score += 120;
    kind = 'name';
    reasonLabel = eng.semanticExactName;
  } else if (node.kind !== 'module' && (nameLower.includes(rawLower) || qualifiedLower.includes(rawLower))) {
    score += 85;
    kind = 'name';
    reasonLabel = eng.semanticDirectName;
  } else if (fileStem === rawLower || fileNameWords.includes(rawLower)) {
    score += 72;
    kind = 'name';
    reasonLabel = eng.semanticPathMatch;
  } else if (pathLower.includes(rawLower)) {
    score += 48;
    kind = 'name';
    reasonLabel = eng.semanticPathMatch;
  }

  // 2. Referenced variable / identifier match
  const exactVar = node.referencedIdentifiers.find((id) => id.toLowerCase().includes(rawLower));
  if (exactVar) {
    score += 55;
    if (kind !== 'name') {
      kind = 'variable';
      reasonLabel = eng.semanticVar(exactVar);
      matchedTerm = exactVar;
    }
  }

  // 3. Multilingual (CJK / Japanese Kana / Korean Hangul) phrase & sliding 2-gram match
  // Uses diminishing marginal contribution + cap so overlapping 2-grams do not outweigh exact ASCII symbol matches in hybrid queries.
  let cjkScore = 0;
  let cjkDocHits = 0;
  let cjkBodyHits = 0;
  for (const phrase of cjkPhrases) {
    if (nameLower.includes(phrase) || pathLower.includes(phrase)) {
      const add = cjkDocHits === 0 ? 50 : 16;
      if (cjkScore < 105) {
        const delta = Math.min(add, 105 - cjkScore);
        score += delta;
        cjkScore += delta;
      }
      cjkDocHits++;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticDocPhrase(phrase);
        matchedTerm = phrase;
      }
    } else if (docLower.includes(phrase) || combinedCommentLower.includes(phrase)) {
      const add = cjkDocHits === 0 ? 46 : 14;
      if (cjkScore < 95) {
        const delta = Math.min(add, 95 - cjkScore);
        score += delta;
        cjkScore += delta;
      }
      cjkDocHits++;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticDocPhrase(phrase);
        matchedTerm = phrase;
      }
    } else if (bodyLower.includes(phrase)) {
      const add = cjkBodyHits === 0 ? 34 : 10;
      if (cjkScore < 80) {
        const delta = Math.min(add, 80 - cjkScore);
        score += delta;
        cjkScore += delta;
      }
      cjkBodyHits++;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBodyPhrase(phrase);
        matchedTerm = phrase;
      }
    }
  }

  // 4. Expanded behavioral / AST identifier & body match (with TF saturation + string literal demotion)
  const searchTerms = Array.from(new Set([...asciiTerms, ...expandedTerms]));
  let behaviorHits = 0;
  for (const term of searchTerms) {
    const inName = node.kind !== 'module' && (nameLower.includes(term) || nameWords.includes(term));
    const inFile = fileNameWords.includes(term) || fileBaseName.includes(term);
    const inVars = node.referencedIdentifiers.some((id) => id.toLowerCase().includes(term));
    const inComments = docLower.includes(term) || combinedCommentLower.includes(term);
    const codeOcc = countOccurrences(codeOnlyLower, term);
    const strOcc = countOccurrences(stringOnlyLower, term);

    if (inName) {
      score += asciiTerms.includes(term) ? 56 : 40;
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBehaviorName(term);
        matchedTerm = term;
      }
    } else if (inFile) {
      score += 38;
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'name';
        reasonLabel = eng.semanticPathMatch;
        matchedTerm = term;
      }
    } else if (inVars) {
      score += asciiTerms.includes(term) ? 30 : 24;
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBehaviorVar(term);
        matchedTerm = term;
      }
    } else if (inComments) {
      score += 20;
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBehaviorDoc(term);
        matchedTerm = term;
      }
    } else if (codeOcc > 0) {
      score += Math.round(computeSaturatedTf(codeOcc) * 4);
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBehaviorBody(term);
        matchedTerm = term;
      }
    } else if (strOcc > 0) {
      score += Math.max(1, Math.round(computeSaturatedTf(strOcc) * 0.8));
      behaviorHits += 1;
      if (!reasonLabel) {
        kind = 'behavior';
        reasonLabel = eng.semanticBehaviorBody(term);
        matchedTerm = term;
      }
    }
  }
  if (behaviorHits >= 2) {
    score += Math.min(20, behaviorHits * 6);
  }

  // 5. Fuzzy subsequence match for typos / abbreviated names (e.g. "wpr" -> "wiper")
  if (score === 0 && rawLower.length >= 3 && /^[\p{L}\p{M}\p{N}_]+$/iu.test(rawLower)) {
    const nameSim = fuzzySubsequenceScore(node.name, rawLower);
    if (nameSim >= 0.56) {
      score += Math.round(nameSim * 44);
      kind = 'fuzzy';
      reasonLabel = eng.semanticFuzzyName;
    } else {
      for (const id of node.referencedIdentifiers) {
        const varSim = fuzzySubsequenceScore(id, rawLower);
        if (varSim >= 0.65) {
          score += Math.round(varSim * 32);
          kind = 'fuzzy';
          reasonLabel = eng.semanticFuzzyVar(id);
          matchedTerm = id;
          break;
        }
      }
    }
  }

  if (score <= 0) return null;

  const fileRole = classifyFileRole(node.filePath);
  const queryNamesDataFile = fileRole === 'data' && doesQueryNameDataFile(rawLower, node.filePath);
  const isDocFile =
    fileRole === 'doc' ||
    /\.(md|mdx|rst|adoc|asciidoc)$/i.test(pathLower) ||
    /(^|\/)(docs?|documentation|wiki|guides?)\//.test(pathLower) ||
    /(^|\/)(readme|changelog|history|contributing|changes|releases|migration|upgrading|authors|notice|license)([^/]*)$/.test(pathLower);
  const isTestFile =
    fileRole === 'test' ||
    ((/(^|\/)(tests?|__tests__|spec|specs|testing|benchmarks?|examples?|samples?)\//.test(pathLower) ||
      (!wantsResourceFiles && /(^|\/)fixtures?\//.test(pathLower)) ||
      /(\.|_)(test|spec)\.[^/]+$/.test(pathLower) ||
      /(^|\/)test_[^/]+\.[^/]+$/.test(pathLower)) && fileRole !== 'data');
  const wantsDocs = /\b(readme|changelog|docs|documentation|markdown)\b|\.md\b|文件|說明|说明|文档|ドキュメント|文書|문서/.test(rawLower);
  const wantsTests = /\b(tests?|specs?|pytest|unittest|jest|vitest)\b|測試|测试|テスト|테스트/.test(rawLower);

  if (fileRole === 'data' && !queryNamesDataFile) {
    score = Math.round(score * 0.06);
  } else if (isDocFile && !wantsDocs) {
    score = Math.round(score * 0.12);
  } else if (isTestFile && !wantsTests) {
    score = Math.round(score * 0.22);
  } else {
    score = Math.round(score * 1.15);
  }

  if (!wantsResourceFiles && !queryNamesDataFile && isResourceOrCatalogFile(node.filePath)) {
    score = Math.round(score * 0.4);
  }

  if (score <= 0) return null;
  return {
    nodeId: node.id,
    score,
    kind,
    reasonLabel,
    matchedTerm,
  };
}

/**
 * Performs semantic + AST structural fuzzy matching across all symbol nodes.
 * Uses direct symbol/comment/behavior scoring plus 1-hop AST dependency edge propagation
 * so structurally coupled callers/callees also surface when searching by behavior.
 */
export function searchAstSymbolsSemantic(
  nodePlans: ComputedNodePlan[],
  edges: DependencyEdge[],
  rawQuery: string,
  semanticEnabled: boolean,
  locale: Locale = 'zh-TW',
): Map<string, SemanticMatchInfo> {
  const { engine: eng } = getMessages(locale);
  const results = new Map<string, SemanticMatchInfo>();
  const trimmed = rawQuery.trim();
  if (!trimmed) return results;

  const lower = trimmed.toLowerCase();

  if (!semanticEnabled) {
    for (const p of nodePlans) {
      const nameMatch =
        p.node.name.toLowerCase().includes(lower) ||
        p.node.qualifiedName.toLowerCase().includes(lower) ||
        p.node.filePath.toLowerCase().includes(lower);
      if (nameMatch) {
        results.set(p.node.id, {
          nodeId: p.node.id,
          score: 80,
          kind: 'name',
          reasonLabel: eng.semanticNameMatch,
        });
        continue;
      }
      const refVar = p.node.referencedIdentifiers.find((id) => id.toLowerCase().includes(lower));
      if (refVar) {
        results.set(p.node.id, {
          nodeId: p.node.id,
          score: 50,
          kind: 'variable',
          reasonLabel: eng.semanticVar(refVar),
          matchedTerm: refVar,
        });
      }
    }
    return results;
  }

  const intent = extractQueryIntent(trimmed);
  const directMatches = new Map<string, SemanticMatchInfo>();

  for (const p of nodePlans) {
    const match = scoreSingleNode(p.node, intent, eng);
    if (match) {
      directMatches.set(p.node.id, match);
      results.set(p.node.id, match);
    }
  }

  // Structural AST propagation: surface 1-hop callers/callees & same-class siblings
  // connected to strong direct semantic matches
  const nodeNameById = new Map(nodePlans.map((p) => [p.node.id, p.node.name]));
  for (const edge of edges) {
    const srcMatch = directMatches.get(edge.sourceNodeId);
    const dstMatch = directMatches.get(edge.targetNodeId);

    if (srcMatch && srcMatch.score >= 24 && !results.has(edge.targetNodeId)) {
      const propagatedScore = Math.round(srcMatch.score * 0.48);
      if (propagatedScore >= 14) {
        const srcName = nodeNameById.get(edge.sourceNodeId) ?? eng.semanticStructFallbackName;
        results.set(edge.targetNodeId, {
          nodeId: edge.targetNodeId,
          score: propagatedScore,
          kind: 'structure',
          reasonLabel: eng.semanticStructCalledBy(srcName),
          matchedTerm: srcName,
        });
      }
    }

    if (dstMatch && dstMatch.score >= 24 && !results.has(edge.sourceNodeId)) {
      const propagatedScore = Math.round(dstMatch.score * 0.45);
      if (propagatedScore >= 14) {
        const dstName = nodeNameById.get(edge.targetNodeId) ?? eng.semanticStructFallbackName;
        results.set(edge.sourceNodeId, {
          nodeId: edge.sourceNodeId,
          score: propagatedScore,
          kind: 'structure',
          reasonLabel: eng.semanticStructCalls(dstName),
          matchedTerm: dstName,
        });
      }
    }
  }

  return results;
}
