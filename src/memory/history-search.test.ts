import test from "node:test";
import assert from "node:assert/strict";
import {
  makeExcerpt,
  scoreHistoryText,
  tokenizeQuery
} from "./history-search.js";

// ---------- tokenizeQuery ----------

test("tokenizeQuery: 按空白切分并去空", () => {
  assert.deepEqual(tokenizeQuery("  foo\tbar\nbaz  "), ["foo", "bar", "baz"]);
});

test("tokenizeQuery: 空串与纯空白返回空数组", () => {
  assert.deepEqual(tokenizeQuery(""), []);
  assert.deepEqual(tokenizeQuery("   \t\n "), []);
});

test("tokenizeQuery: 小写归一", () => {
  assert.deepEqual(tokenizeQuery("Hello World"), ["hello", "world"]);
});

test("tokenizeQuery: NFKC 归一（全角转半角）", () => {
  assert.deepEqual(tokenizeQuery("ＡＢＣ"), ["abc"]);
  assert.deepEqual(tokenizeQuery("Ｈｅｌｌｏ　Ｗｏｒｌｄ"), ["hello", "world"]);
});

test("tokenizeQuery: 去重且保持首次出现顺序", () => {
  assert.deepEqual(tokenizeQuery("Alpha alpha ALPHA beta"), ["alpha", "beta"]);
});

test("tokenizeQuery: 最多保留 8 个词", () => {
  const tokens = tokenizeQuery("a b c d e f g h i j");
  assert.equal(tokens.length, 8);
  assert.deepEqual(tokens, ["a", "b", "c", "d", "e", "f", "g", "h"]);
});

// ---------- scoreHistoryText ----------

test("scoreHistoryText: 英文完整子串命中得 1 分且 index 指向命中位置", () => {
  const text = "please set the budget to 12000 chars";
  const result = scoreHistoryText(text, ["budget"]);

  assert.equal(result.score, 1);
  assert.equal(result.index, text.indexOf("budget"));
});

test("scoreHistoryText: 中文完整子串命中得 1 分且 index 指向命中位置", () => {
  const text = "今天的对话摘要如下";
  const result = scoreHistoryText(text, ["对话"]);

  assert.equal(result.score, 1);
  assert.equal(result.index, 3);
});

test("scoreHistoryText: 无命中时 score=0 / index=-1", () => {
  const result = scoreHistoryText("完全没有关系的内容", ["budget"]);

  assert.equal(result.score, 0);
  assert.equal(result.index, -1);
});

test("scoreHistoryText: 多个 token 分数累加、index 取最早命中位置", () => {
  const text = "beta and alpha";
  const result = scoreHistoryText(text, ["alpha", "beta"]);

  assert.equal(result.score, 2);
  assert.equal(result.index, 0);
});

test("scoreHistoryText: 中文长词（>=3 字）二元组模糊命中率达标时给分", () => {
  // token 二元组：历史 / 史查 / 查询 / 询结 / 结果
  // 文本含 历史、查询、结果（3/5 = 0.6），但不含完整子串
  const text = "我们先做历史记录，再查询，最后看结果。";
  const token = "历史查询结果";
  assert.ok(!text.includes(token), "前置条件：文本不应包含完整子串");

  const result = scoreHistoryText(text, [token]);
  assert.ok(Math.abs(result.score - 0.3) < 1e-6, `期望 0.3，实际 ${result.score}`);
});

test("scoreHistoryText: 中文长词二元组命中率低于 0.6 时不得分", () => {
  // 只命中 历史、结果（2/5 = 0.4）
  const text = "历史与结果";
  const result = scoreHistoryText(text, ["历史查询结果"]);

  assert.equal(result.score, 0);
  assert.equal(result.index, -1);
});

test("scoreHistoryText: 模糊命中不会叠加完整子串的 1 分", () => {
  const text = "我们先做历史记录，再查询，最后看结果。";
  const result = scoreHistoryText(text, ["历史查询结果"]);

  assert.ok(result.score < 1);
});

test("scoreHistoryText: 两个字的 CJK token 只做完整子串匹配", () => {
  // "对话" 只有 2 字，不走二元组模糊分支；文本不含 "对话" 时不得分
  const result = scoreHistoryText("今天的聊天摘要", ["对话"]);

  assert.equal(result.score, 0);
  assert.equal(result.index, -1);
});

// ---------- makeExcerpt ----------

test("makeExcerpt: 文本未超过上限时原样返回", () => {
  assert.equal(makeExcerpt("hello world", 6, 100), "hello world");
});

test("makeExcerpt: 空白压平为单个空格", () => {
  assert.equal(makeExcerpt("a   b\n\tc", 0, 100), "a b c");
});

test("makeExcerpt: 命中点居中裁剪，首尾带省略号，长度不超上限", () => {
  const text = `${"x".repeat(100)}KEYWORD${"y".repeat(100)}`;
  const excerpt = makeExcerpt(text, 100, 40);

  assert.ok(excerpt.includes("KEYWORD"), `摘录应包含关键词，实际：${excerpt}`);
  assert.ok(excerpt.startsWith("…"), `应在头部加省略号，实际：${excerpt}`);
  assert.ok(excerpt.endsWith("…"), `应在尾部加省略号，实际：${excerpt}`);
  assert.ok(excerpt.length <= 40, `长度应 <= 40，实际 ${excerpt.length}`);
});

test("makeExcerpt: index<0 时从头部取，只在尾部加省略号", () => {
  const excerpt = makeExcerpt("a".repeat(100), -1, 20);

  assert.ok(excerpt.length <= 20);
  assert.ok(excerpt.startsWith("a"), `应从头部开始，实际：${excerpt}`);
  assert.ok(excerpt.endsWith("…"), `应在尾部加省略号，实际：${excerpt}`);
  assert.ok(!excerpt.startsWith("…"));
});

test("makeExcerpt: 任何 maxChars 下长度都不超上限（含极小值）", () => {
  const text = `${"a".repeat(50)}目标${"b".repeat(50)}`;

  for (const maxChars of [1, 2, 3, 5, 8, 13, 20, 50]) {
    for (const index of [-1, 0, 10, 50, 52, 5000]) {
      const excerpt = makeExcerpt(text, index, maxChars);
      assert.ok(
        excerpt.length <= maxChars,
        `maxChars=${maxChars} index=${index} 时长度 ${excerpt.length} 超限：${JSON.stringify(excerpt)}`
      );
    }
  }
});

test("makeExcerpt: index 超界不抛错且长度合规", () => {
  const excerpt = makeExcerpt("short text", 999999, 5);

  assert.ok(excerpt.length <= 5);
});

test("makeExcerpt: 空文本返回空串或不超限内容", () => {
  const excerpt = makeExcerpt("", 0, 10);

  assert.ok(excerpt.length <= 10);
});
