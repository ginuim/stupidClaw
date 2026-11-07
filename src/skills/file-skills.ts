import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  formatSkillsForPrompt,
  loadSkillsFromDir,
  type Skill
} from "@earendil-works/pi-coding-agent";
import { resolveSafePath } from "../memory/workspace-path.js";
import type { SkillMeta } from "./contracts.js";

const BUILTIN_SKILLS_DIR = fileURLToPath(
  new URL("../../builtin-skills", import.meta.url)
);

// 延后到调用时解析：数据目录由 STUPID_DATA_DIR 决定，模块加载时 dotenv 可能还没跑
function projectSkillDirs(): Array<{ dir: string; source: string }> {
  return [
    {
      dir: resolveSafePath("skills"),
      source: "project:skills"
    },
    {
      dir: BUILTIN_SKILLS_DIR,
      source: "builtin"
    }
  ];
}

export function loadStandardFileSkills(): Skill[] {
  const all: Skill[] = [];
  const seen = new Set<string>();

  for (const item of projectSkillDirs()) {
    if (!fs.existsSync(item.dir) || !fs.statSync(item.dir).isDirectory()) {
      continue;
    }
    const result = loadSkillsFromDir({
      dir: item.dir,
      source: item.source
    });
    for (const skill of result.skills) {
      if (seen.has(skill.name)) {
        continue;
      }
      seen.add(skill.name);
      all.push(skill);
    }
  }

  return all;
}

export function buildStandardFileSkillsPrompt(): string {
  const skills = loadStandardFileSkills();
  if (skills.length === 0) {
    return "";
  }
  return formatSkillsForPrompt(skills);
}

export function getStandardFileSkillMetas(): SkillMeta[] {
  return loadStandardFileSkills().map((skill) => ({
    name: skill.name,
    description: skill.description,
    exposure: "on_demand" as const
  }));
}
