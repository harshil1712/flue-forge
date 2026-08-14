import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface VerificationStep extends CommandResult {
  name: string;
  command: string;
  args: string[];
}

export interface VerificationResult {
  ok: boolean;
  steps: VerificationStep[];
}

export type CommandRunner = (
  command: string,
  args: string[],
  cwd: string,
) => Promise<CommandResult>;

export const runCommand: CommandRunner = async (command, args, cwd) => {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd,
      timeout: 10 * 60_000,
      maxBuffer: 10_000_000,
      env: { ...process.env, CI: "1" },
    });
    return { exitCode: 0, stdout, stderr };
  } catch (error) {
    const result = error as Error & {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: typeof result.code === "number" ? result.code : 1,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? result.message,
    };
  }
};

async function d1Bindings(cwd: string): Promise<string[]> {
  const configPath = path.join(cwd, "wrangler.jsonc");
  const source = await readFile(configPath, "utf8").catch(() => "");
  if (!source.includes('"d1_databases"')) return [];

  const section = source.match(/"d1_databases"\s*:\s*\[([\s\S]*?)\]/)?.[1] ?? "";
  return [...section.matchAll(/"binding"\s*:\s*"([A-Za-z_][A-Za-z0-9_]*)"/g)]
    .map((match) => match[1])
    .filter((binding): binding is string => binding !== undefined);
}

export async function runVerification(
  cwd: string,
  runner: CommandRunner = runCommand,
): Promise<VerificationResult> {
  const commands: Array<{ name: string; command: string; args: string[] }> = [
    {
      name: "install",
      command: "npm",
      args: ["install", "--no-audit", "--no-fund"],
    },
    {
      name: "typecheck",
      command: "npx",
      args: ["--no-install", "tsc", "--noEmit"],
    },
    {
      name: "build",
      command: "npx",
      args: ["--no-install", "vite", "build"],
    },
  ];

  for (const binding of await d1Bindings(cwd)) {
    commands.push({
      name: `d1:${binding}`,
      command: "npx",
      args: [
        "--no-install",
        "wrangler",
        "d1",
        "migrations",
        "apply",
        binding,
        "--local",
      ],
    });
  }

  const steps: VerificationStep[] = [];
  for (const step of commands) {
    const result = await runner(step.command, step.args, cwd);
    steps.push({ ...step, ...result });
    if (result.exitCode !== 0) return { ok: false, steps };
  }

  return { ok: true, steps };
}

export function formatVerification(result: VerificationResult): string {
  return result.steps
    .map((step) => {
      const status = step.exitCode === 0 ? "PASS" : "FAIL";
      const output = [step.stdout, step.stderr].filter(Boolean).join("\n").trim();
      return `${status} ${step.name}${output ? `\n${output}` : ""}`;
    })
    .join("\n\n");
}
