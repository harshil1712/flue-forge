# flue-forge

> **Early-stage software.** This project is public for development and collaboration, but it is not ready for promotion or production use. Expect rough edges and breaking changes.

`flue-forge` is a local terminal app that plans, scaffolds, and build-verifies Cloudflare-targeted [Flue](https://flueframework.com/) agents.

Describe the agent you want to create. Forge interviews you, proposes an implementation plan, and waits for approval before writing anything. It then scaffolds the project, lets a builder agent implement the plan on your machine, and verifies the result locally. It does not deploy the generated project.

## Requirements

- Node.js 26.4 or newer
- An interactive terminal
- A Cloudflare account with Workers AI access
- Access to the `@cf/moonshotai/kimi-k2.6` Workers AI model
- `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_KEY` in a `.env` file in the directory where you run Forge, or exported in your shell

Forge validates both credentials before starting. They are used only by the local Forge process and are not copied into generated projects.

## Setup

```sh
git clone https://github.com/harshil1712/flue-forge.git
cd flue-forge
npm install
cp .env.example .env
```

Add your Cloudflare account ID and API token to `.env`:

```dotenv
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_API_KEY=
```

The `.env` file is ignored by Git. Do not commit credentials.

## Usage

```sh
npm run dev -- ./my-flue-agent
```

The target must not exist, or must be an empty directory whose name is a lowercase slug. Its parent directory must already exist.

1. The planner asks questions and presents a plan. No files have been changed yet.
2. Type `y` or press `Ctrl+Y` to approve, enter feedback to revise the plan, or type `q` to quit.
3. Forge creates a Cloudflare Flue scaffold and the builder implements the approved plan.
4. Forge runs `npm install`, `tsc --noEmit`, `vite build`, and any configured local D1 migrations.
5. If verification fails, the builder gets up to two repair rounds after its initial implementation attempt.

The prompt remains available while the planner or builder works. Submitted feedback is queued until the current work settles. `Escape` clears typed input; with an empty input it cancels the active operation. After a planner failure or cancellation, press `R` to retry the last safe action.

## Safety

Forge is a **trusted local coding harness, not a security sandbox**. The builder writes files and runs commands with your user permissions inside the selected target directory. Review the proposed plan before approving it.

Generated projects are verified locally only. Forge does not deploy them or apply remote database migrations.

## Current limitations

- Sessions are not persisted between runs.
- There are no Git checkpoints, diffs, or undo controls.
- There is no deployment or remote smoke testing.
- There are no reviewer subagents or model-selection controls.
- Verification confirms that a project builds locally; it does not guarantee successful deployment.

See [`DESIGN.md`](./DESIGN.md) for the current architecture and scope.

## Development

```sh
npm run typecheck
npm test
npm run build
```

`npm run build` writes the executable bundle to `dist/`. Build artifacts are not committed.

## Contributing

Issues and focused fixes are welcome. This project is still taking shape, so please discuss substantial changes before opening a large pull request.

## License

[MIT](./LICENSE)
