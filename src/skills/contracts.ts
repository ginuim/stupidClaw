import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "@earendil-works/pi-schema";

export type SkillExposure = "always" | "on_demand";

export interface SkillMeta {
  name: string;
  description: string;
  exposure: SkillExposure;
}

export interface SkillContext {
  chatId: string;
}

export interface SkillDefinition<TParams extends TSchema = TSchema>
  extends SkillMeta {
  tool: ToolDefinition<TParams>;
}
