import { cloudflareWorkersAIProvider } from "@earendil-works/pi-ai/providers/cloudflare-workers-ai";

export function createForgeProviders() {
  return [cloudflareWorkersAIProvider()];
}
