import { describe, expect, it } from "vitest";
import {
  FORGE_MODEL,
  ForgeBuilder,
  ForgePlanner,
} from "../src/agents/forge.js";
import { createForgeProviders } from "../src/providers.js";

describe("forge agents", () => {
  it("loads with the URL-backed Workers AI provider on Node", () => {
    expect(FORGE_MODEL).toBe("cloudflare-workers-ai/@cf/moonshotai/kimi-k2.6");
    expect(ForgePlanner.agentName).toBe("forge-planner");
    expect(ForgeBuilder.agentName).toBe("forge-builder");
    expect(ForgeBuilder.initialData).toBeDefined();

    const providers = createForgeProviders();
    expect(providers.map((provider) => provider.id)).toEqual(["cloudflare-workers-ai"]);
    expect(
      providers[0]?.getModels().some((model) => model.id === "@cf/moonshotai/kimi-k2.6"),
    ).toBe(true);
  });
});
