/**
 * Multilingual Unicode Script Boundary Tokenizer & Sliding 2-gram Slicer
 * Zero external dependencies.
 * - Space-separated global languages (Cyrillic, European Latin with diacritics,
 *   Indonesian, Vietnamese, etc.) are extracted as complete word tokens without 2-gram noise.
 * - Unsegmented writing systems (CJK Hanzi/Kanji, Japanese Hiragana/Katakana,
 *   Korean Hangul, and Thai) are partitioned by script boundary and sliced into
 *   overlapping sliding 2-grams for continuous character matching.
 */

export const UNSEGMENTED_SCRIPT_RE =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f\uac00-\ud7af\u1100-\u11ff\u3130-\u318f\u0e00-\u0e7f]/u;

export const MULTILINGUAL_SCRIPT_RE = UNSEGMENTED_SCRIPT_RE;

const SCRIPT_SEGMENT_RE =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+|[\u3040-\u309f]+|[\u30a0-\u30ff\uff66-\uff9f]+|[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]+|[\u0e00-\u0e7f]+|[\p{L}\p{M}\p{N}_]+/gu;

/**
 * Segments input across Unicode script boundaries. Space-separated global words
 * are preserved intact (no 2-gram slicing), while unsegmented script runs
 * (CJK Han, Japanese Hiragana, Japanese Katakana, Korean Hangul, Thai) emit the
 * full segment (if length > 2) plus overlapping sliding 2-grams.
 */
export function tokenizeCJK2gram(text: string): string[] {
  const raw = String(text || '').trim();
  if (!raw) return [];

  const segments = raw.match(SCRIPT_SEGMENT_RE) ?? [];
  const results: string[] = [];
  const seen = new Set<string>();

  const addToken = (tok: string) => {
    if (tok && !seen.has(tok)) {
      seen.add(tok);
      results.push(tok);
    }
  };

  for (const seg of segments) {
    if (!UNSEGMENTED_SCRIPT_RE.test(seg)) {
      // Space-separated global language words (English, Russian, Spanish, French, German, Indonesian, Vietnamese, etc.)
      if (seg.length >= 2) {
        addToken(seg.toLowerCase());
      }
      continue;
    }

    // Unsegmented writing systems (CJK Han, Japanese Hiragana/Katakana, Korean Hangul, Thai)
    if (seg.length >= 2) {
      if (seg.length > 2) {
        addToken(seg);
      }
      for (let i = 0; i <= seg.length - 2; i++) {
        addToken(seg.slice(i, i + 2));
      }
    }
  }

  if (results.length > 0) return results;
  return [raw.toLowerCase()];
}

/**
 * Backward-compatible export retained for callers expecting the legacy symbol.
 * Hardcoded bilingual dictionaries have been removed in v0.5.0 in favor of
 * Unicode script segmentation and hybrid agent queries.
 */
export function getCJKPairMap(): Record<string, string[]> {
  return {};
}

/**
 * Backward-compatible export retained for callers expecting the legacy signature.
 */
export function bilingualLookup(term: string): string[] {
  return [term];
}