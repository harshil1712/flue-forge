import { existsSync } from "node:fs";
import path from "node:path";

export function loadLocalEnvironment(
  envPath = path.join(process.cwd(), ".env"),
): boolean {
  if (!existsSync(envPath)) return false;
  process.loadEnvFile(envPath);
  return true;
}
