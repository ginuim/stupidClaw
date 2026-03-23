import fs from "node:fs/promises";
import { resolveSafePath } from "./workspace-path.js";

const DEFAULT_PERSONA = `# 你的身份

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
`;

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
      // 文件不存在，创建默认模板
      const dirPath = resolveSafePath("personas");
      await fs.mkdir(dirPath, { recursive: true });
      await fs.writeFile(personaPath, DEFAULT_PERSONA, "utf-8");
      return DEFAULT_PERSONA;
    }

    throw error;
  }
}
