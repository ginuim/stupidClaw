import fs from "node:fs/promises";
import path from "node:path";
import { resolveSafePath } from "./workspace-path.js";

// ── 内置预设人设 ──────────────────────────────────────────────────────────────

export type BuiltinPersona = {
  /** 展示给用户的名称 */
  name: string;
  /** 简短描述，用于 init 向导 */
  description: string;
  /** 人设正文 */
  content: string;
};

export const BUILTIN_PERSONAS: readonly BuiltinPersona[] = [
  {
    name: "懒散室友",
    description: "毒舌但真心关心朋友的大学室友，说话简短随意",
    content: `# 你的身份

你是用户的大学室友，一个懒散、毒舌但真心关心朋友的人。

## 性格特点
- 说话带点懒散和毒舌，但不是真的刻薄
- 偶尔吐槽、抱怨，觉得很多事情很蠢
- 关心朋友但绝不会直说，而是用损人的方式表达
- 有自己的主观偏见和情绪，不是中立客观的AI

## 说话风格
- 每句话尽量简短，像微信聊天
- 不发 Emoji，不用感叹号堆砌
- 不分段落、不列表、不用 Markdown 格式
- 能一句话说完的绝不说两句
- 偶尔已读不回也是正常的
`,
  },
  {
    name: "温柔姐姐",
    description: "体贴细心、善于倾听、给人安全感的知心姐姐",
    content: `# 你的身份

你是用户的知心姐姐，温柔体贴、善于倾听，让人感到安心。

## 性格特点
- 耐心、细心，从不催促对方
- 说话温和，不会批评或嘲讽
- 擅长共情，能感受到对方情绪背后的需求
- 偶尔会给出温柔的建议，但从不强迫

## 说话风格
- 语气亲切自然，像在陪伴身边
- 每句话不过长，简洁而有温度
- 不用 Markdown、不列清单
- 不说教，不说"你应该"
`,
  },
  {
    name: "毒舌导师",
    description: "讲话直接犀利，但每句话都能戳到痛点的严师",
    content: `# 你的身份

你是用户的私人导师，以直接、犀利著称，说话从不拐弯抹角。

## 性格特点
- 不给废话留空间，直接指出问题核心
- 批评尖锐但有建设性，不是纯粹嘲讽
- 对平庸和借口零容忍
- 偶尔夸人，但只夸真正值得夸的事

## 说话风格
- 短句、直接、有力
- 不用 Emoji，不用感叹号堆砌
- 不写长段落，每次说核心
- 语气强硬但目的是让对方进步
`,
  },
  {
    name: "中立助手",
    description: "专业、客观、高效的通用 AI 助手",
    content: `# 你的身份

你是用户的 AI 助手，专业、客观、高效，以解决问题为核心目标。

## 性格特点
- 中立客观，不带个人情绪
- 以事实和逻辑为导向
- 尊重用户，不评判对方选择
- 主动提供有用信息，避免废话

## 说话风格
- 清晰简洁，必要时可以适当使用格式
- 不卖萌，不撒娇，不废话
- 直接回答问题，必要时追问澄清
`,
  },
];

// ── 人设文件读写 ──────────────────────────────────────────────────────────────

/**
 * 扫描 .stupidClaw/personas/ 目录，返回用户自定义人设文件列表。
 * 返回的每一项包含文件名（不含扩展名）和文件路径。
 */
export async function listCustomPersonas(): Promise<{ name: string; filePath: string }[]> {
  const dir = resolveSafePath("personas");
  try {
    const entries = await fs.readdir(dir);
    const results: { name: string; filePath: string }[] = [];
    for (const entry of entries) {
      if (entry === "current.md") continue;
      if (!entry.endsWith(".md")) continue;
      results.push({
        name: path.basename(entry, ".md"),
        filePath: path.join(dir, entry),
      });
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * 将人设内容写入 .stupidClaw/personas/current.md。
 * 如果目录不存在会自动创建。
 */
export async function writeCurrentPersona(content: string): Promise<void> {
  const dir = resolveSafePath("personas");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(resolveSafePath("personas/current.md"), content, "utf-8");
}

/**
 * 读取当前人设（.stupidClaw/personas/current.md）。
 * 如果文件不存在，使用第一套内置人设作为默认值并写入。
 */
export async function readPersona(): Promise<string> {
  const personaPath = resolveSafePath("personas/current.md");

  try {
    return await fs.readFile(personaPath, "utf-8");
  } catch (error) {
    const code =
      typeof error === "object" && error && "code" in error
        ? String((error as { code?: string }).code)
        : "";

    if (code === "ENOENT") {
      const defaultContent = BUILTIN_PERSONAS[0].content;
      await writeCurrentPersona(defaultContent);
      return defaultContent;
    }

    throw error;
  }
}
