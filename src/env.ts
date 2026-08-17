import { existsSync } from "node:fs";
import path from "node:path";

export function loadLocalEnvironment(
  envPath = path.join(process.cwd(), ".env"),
): boolean {
  if (!existsSync(envPath)) return false;
  process.loadEnvFile(envPath);
  return true;
}

export interface EnvironmentProblem {
  variable: string;
  message: string;
}

const REQUIRED_VARIABLES: Record<string, string> = {
  CLOUDFLARE_ACCOUNT_ID:
    "Your Cloudflare account ID. Find it in the Cloudflare dashboard URL "
    + "(https://dash.cloudflare.com/<account-id>) or in `npx wrangler whoami`.",
  CLOUDFLARE_API_KEY:
    "A Cloudflare API token with Workers AI access. Create one under "
    + "My Profile > API Tokens (the Workers AI template works).",
};

export function validateForgeEnvironment(): EnvironmentProblem[] {
  const problems: EnvironmentProblem[] = [];
  for (const [variable, guidance] of Object.entries(REQUIRED_VARIABLES)) {
    if (!process.env[variable]?.trim()) {
      problems.push({
        variable,
        message: `Missing ${variable}. ${guidance} Add it to your project .env file or export it in your shell before starting Forge.`,
      });
    }
  }
  return problems;
}

export function formatEnvironmentProblems(problems: EnvironmentProblem[]): string {
  return problems
    .map((problem) => `• ${problem.variable}: ${problem.message}`)
    .join("\n");
}
