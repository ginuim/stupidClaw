/**
 * 历史对话检索的纯文本工具：分词、打分、摘录。
 *
 * 参考 TACO 的 sessionSearch：只对 user/assistant 正文做关键词检索，
 * 中文用二元组容忍措辞差异，返回短摘录而不是整段回放。
 */

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/;
const MAX_TOKENS = 8;

function normalizeText(value: unknown): string {
  return String(value ?? "").normalize("NFKC");
}

/** NFKC 规范化 + 小写，按空白切分，去空、去重，最多 8 个词。 */
export function tokenizeQuery(query: string): string[] {
  const tokens = normalizeText(query)
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return [...new Set(tokens)].slice(0, MAX_TOKENS);
}

function bigramsOf(token: string): string[] {
  const chars = [...token];
  const grams = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i += 1) {
    grams.add(chars[i] + chars[i + 1]);
  }
  return [...grams];
}

/**
 * 计算一段文本对查询词的命中分数。完整词命中计 1；较长的中文词在二元组命中率 ≥ 60% 时
 * 按比例计分，容忍检索词与原文措辞略有不同。返回最早命中位置，未命中为 -1。
 */
export function scoreHistoryText(
  text: string,
  tokens: string[]
): { score: number; index: number } {
  const lower = normalizeText(text).toLowerCase();
  let score = 0;
  let first = -1;
  const note = (idx: number) => {
    if (idx >= 0 && (first < 0 || idx < first)) {
      first = idx;
    }
  };

  for (const token of tokens) {
    const idx = lower.indexOf(token);
    if (idx >= 0) {
      score += 1;
      note(idx);
      continue;
    }
    if (CJK.test(token) && [...token].length >= 3) {
      const grams = bigramsOf(token);
      const hits = grams.filter((gram) => lower.includes(gram));
      if (grams.length > 0 && hits.length / grams.length >= 0.6) {
        score += 0.5 * (hits.length / grams.length);
        note(lower.indexOf(hits[0]));
      }
    }
  }

  return { score, index: first };
}

/**
 * 生成围绕命中点的短摘录：压平空白，超出 maxChars 时加首尾省略号，
 * 返回长度保证不超过 maxChars。index 为 -1 时从头开始。
 */
export function makeExcerpt(text: string, index: number, maxChars: number): string {
  const raw = normalizeText(text);
  const limit = Math.max(1, Math.floor(maxChars));
  if (limit <= 2) {
    return raw.replace(/\s+/g, " ").trim().slice(0, limit);
  }
  if (raw.trim().length === 0) {
    return "";
  }

  const at = index < 0 ? 0 : Math.min(Math.max(index, 0), Math.max(0, raw.length - 1));
  let start = Math.max(0, at - Math.floor(limit / 2));
  let end = Math.min(raw.length, start + limit * 2);
  if (end - start < limit) {
    start = Math.max(0, end - limit);
  }

  let flat = raw.slice(start, end).replace(/\s+/g, " ").trim();
  const head = start > 0;
  let tail = end < raw.length;
  if (flat.length > limit) {
    tail = true;
  } else if (flat.length <= limit && !head && !tail) {
    return flat;
  }

  const coreBudget = Math.max(1, limit - (head ? 1 : 0) - (tail ? 1 : 0));
  if (flat.length > coreBudget) {
    flat = flat.slice(0, coreBudget).trimEnd();
  }
  return `${head ? "…" : ""}${flat}${tail ? "…" : ""}`;
}
