# flue-forge — A TUI for Building Flue Agents

## 1. Concept

`flue-forge` is a local coding-agent TUI that interviews a user about the Flue agent they want, proposes a small implementation plan, then scaffolds and verifies the project on the user's machine.

The MVP is intentionally closer to a coding-agent harness than a hosted agent platform:

- it runs as a Node.js process in a terminal;
- it reads and writes the host filesystem directly;
- it executes normal local commands such as `npm install` and `vite build`;
- the user watches the work and approves the plan before files are changed.

Generated agents target Cloudflare Workers and use Workers AI by default.

## 2. MVP decisions

| Question | Decision |
|---|---|
| Product surface | Interactive TUI, similar to other coding-agent harnesses |
| Runtime | Node.js 26.4+ with experimental FFI, required by OpenTUI's native renderer |
| Filesystem | Deliberate host access through Flue's `local()` environment; this is not a security sandbox |
| Generated project target | Cloudflare Workers + Durable Objects |
| Forge inference | Workers AI over its URL-backed provider, because the forge runs outside Cloudflare Workers |
| Generated-agent inference | Workers AI through the Worker's `AI` binding |
| Gating | One explicit approval before scaffolding or modifying files |
| Verification claim | Locally build-verified, not deployment-verified |
| Persistence | None for the MVP beyond files written to disk; restarting begins a new forge conversation |

## 3. Provider configuration

The forge is a Node-target application, so it cannot use the Cloudflare-only `env.AI` binding provider. It uses Flue's URL-backed Workers AI provider instead:

```ts
useModel('cloudflare-workers-ai/@cf/moonshotai/kimi-k2.6');
```

The local process reads these credentials from its environment:

```text
CLOUDFLARE_ACCOUNT_ID
CLOUDFLARE_API_KEY
```

Credentials belong to the forge process only. They are never copied into generated projects.

Generated Cloudflare agents use the binding-backed provider:

```ts
useModel('cloudflare/@cf/moonshotai/kimi-k2.6');
```

Their `wrangler.jsonc` includes:

```jsonc
{
  "ai": { "binding": "AI" }
}
```

This requires no model-provider secret in the generated project; authorization and billing follow the Cloudflare account when the Worker runs.

## 4. Project layout

```text
flue-forge/
├─ package.json
├─ tsconfig.json
├─ flue.config.ts                 # target: node
├─ src/
│  ├─ cli.tsx                     # TUI entry point and application state
│  ├─ agents/forge.ts             # exports ForgePlanner and ForgeBuilder
│  ├─ tools/docs.ts               # narrow wrapper around `npx flue docs`
│  ├─ tools/project.ts            # create/write project files
│  ├─ tools/verify.ts             # deterministic verification command runner
│  └─ prompts/forge.ts            # concise Flue authoring instructions
└─ tests/
   ├─ project-path.test.ts
   └─ verify.test.ts
```

Use OpenTUI's React renderer. The TUI owns interaction state and renders:

- conversation and plan;
- approval prompt;
- current tool/command activity;
- changed files;
- verification results;
- final next steps.

The TUI embeds Flue with `start()` from `@flue/runtime/node`; it does not shell out to `flue run`. The runtime starts once for the life of the TUI process.

## 5. MVP flow

### Stage 1: Understand and plan

1. Ask only the questions needed to identify the agent's purpose, tools, inputs, outputs, and safety boundaries.
2. Inspect the installed Flue documentation with `npx flue docs search/read` when API details are needed.
3. Present a concise plan and expected file list.
4. The TUI asks the user to approve, revise, or cancel.

The TUI, rather than the model, records approval. `ForgePlanner` has a narrow documentation tool that executes only the supported `npx flue docs search/read` commands; it has no general filesystem or shell tools. After approval, the TUI creates the approved empty project directory and starts a separate `ForgeBuilder` conversation. It passes the approved plan to the builder and mounts `local({ cwd: approvedProjectDirectory })` only for that agent.

### Stage 2: Build

1. Scaffold a Cloudflare-target project into the builder's current directory with `flue init .`, avoiding an extra nested project directory.
2. Write the minimum required agent, application route, configuration, and skill/tool files.
3. Use the Flue version installed by the forge and consult that version's bundled documentation.
4. Show file and command activity in the TUI.

The MVP uses one capable Workers AI model for both planning and implementation. It does not attempt phase-based model switching.

### Stage 3: Verify and hand over

Run a deterministic pipeline:

1. `npm install`
2. `tsc --noEmit`
3. `vite build`
4. If D1 migrations exist, apply them to a fresh local database with `wrangler d1 migrations apply <binding> --local`

Stop on the first failure, return structured stdout/stderr and exit status to the agent, allow fixes, then rerun from the failed step.

The final screen reports exactly what passed. It must not claim that the project was deployed or that Cloudflare accepted its Durable Object migration history. Deployment and remote smoke testing are post-MVP features.

After a successful verification, the user can submit feedback to the existing builder conversation. The builder updates the project in place and the TUI runs the same deterministic verification-and-repair loop again. The session remains open until the user exits.

## 6. Host-access contract

Host execution is a product decision, matching local coding-agent harnesses. The TUI must state clearly that commands and generated code run with the user's permissions.

Host access does not remove the need to prevent accidental writes:

- Resolve the selected project directory to an absolute canonical path.
- Require a simple project slug when creating a new directory.
- Never interpolate model-provided paths into shell command strings; use argument arrays.
- Refuse to overwrite a non-empty directory unless the user explicitly confirms it in the TUI.
- Do not use `--force` by default.
- Display the working directory before approval.
- Keep provider credentials in the forge process environment and out of generated files and model-visible shell output.

These are guardrails against accidents, not an isolation boundary.

## 7. Deliberate MVP omissions

The MVP does not include:

- reviewer subagents;
- multiple phase-specific models;
- durable conversation recovery;
- `useDataWriter` progress channels;
- automatic README generation or `git init`;
- deployment, remote D1 migration application, or remote smoke tests;
- a large embedded reference skill copied from other projects.

These can be added after the basic TUI build loop is reliable.

## 8. Testing

- Path tests: traversal, absolute paths, symlinks, existing non-empty directories, and invalid slugs.
- Verification tests: successful fixture, install failure, typecheck failure, build failure, timeout, and structured output.
- Provider configuration test: the forge resolves the URL-backed Workers AI model in its local runtime.
- One manually run golden path: generate a minimal Workers AI-backed Flue agent and confirm `npm install`, typecheck, and build pass.

## 9. Post-MVP options

- Persistent sessions backed by SQLite.
- A read-only reviewer pass.
- Local Worker HTTP smoke tests through Vite/workerd.
- `wrangler deploy --dry-run` and optional authenticated deployment.
- Git-aware diffs, checkpoints, and rollback.
- Per-command permission prompts and allow/deny rules.
