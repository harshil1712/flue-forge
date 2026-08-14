import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { defineTool } from "@flue/runtime";
import * as v from "valibot";

const execFileAsync = promisify(execFile);
const MAX_OUTPUT = 30_000;

function bounded(value: string): string {
  return value.length <= MAX_OUTPUT
    ? value
    : `${value.slice(0, MAX_OUTPUT)}\n[output truncated]`;
}

export const flueDocs = defineTool({
  name: "flue_docs",
  description:
    "Search or read the documentation bundled with the installed Flue version. Use search to find a page, then read with the returned document path.",
  input: v.object({
    action: v.picklist(["search", "read"]),
    query: v.optional(v.pipe(v.string(), v.minLength(1))),
    path: v.optional(v.pipe(v.string(), v.minLength(1))),
  }),
  async run({ data, signal }) {
    const argument = data.action === "search" ? data.query : data.path;
    if (!argument) {
      return {
        output: {
          error: data.action === "search"
            ? "A query is required for search."
            : "A document path is required for read.",
        },
      };
    }
    const args = data.action === "search"
      ? ["--no-install", "flue", "docs", "search", argument]
      : ["--no-install", "flue", "docs", "read", argument];

    try {
      const { stdout, stderr } = await execFileAsync("npx", args, {
        cwd: process.cwd(),
        signal,
        timeout: 30_000,
        maxBuffer: 1_000_000,
      });
      return {
        output: {
          stdout: bounded(stdout),
          stderr: bounded(stderr),
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { output: { error: bounded(message) } };
    }
  },
});
