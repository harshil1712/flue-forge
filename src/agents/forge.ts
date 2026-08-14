"use agent";

import {
  useInitialData,
  useModel,
  useSandbox,
  useTool,
} from "@flue/runtime";
import { local } from "@flue/runtime/node";
import * as v from "valibot";
import { builderPrompt, plannerPrompt } from "../prompts/forge.js";
import { flueDocs } from "../tools/docs.js";

export const FORGE_MODEL = "cloudflare-workers-ai/@cf/moonshotai/kimi-k2.6";

export interface BuilderData {
  cwd: string;
  plan: string;
}

export function ForgePlanner() {
  useModel(FORGE_MODEL);
  useTool(flueDocs);
  return plannerPrompt;
}

ForgePlanner.agentName = "forge-planner";

export function ForgeBuilder() {
  useModel(FORGE_MODEL);
  const data = useInitialData<BuilderData>();
  useSandbox(local({ cwd: data.cwd }));
  return builderPrompt(data.plan, data.cwd);
}

ForgeBuilder.agentName = "forge-builder";
ForgeBuilder.initialData = v.object({
  cwd: v.string(),
  plan: v.string(),
});
