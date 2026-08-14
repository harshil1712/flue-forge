# flue-forge

A local TUI that plans, scaffolds, and build-verifies Cloudflare-targeted Flue agents.

## Requirements

- Node.js 26.4 or newer (OpenTUI's native renderer uses Node's experimental FFI)
- A Cloudflare account with Workers AI access
- `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_KEY` in the project `.env` file or process environment

## Run locally

```sh
npm install
npm run dev -- ./my-flue-agent
```

The target must not exist or must be an empty directory whose name is a lowercase slug. The planner interviews you and presents a plan. Type `y` to approve it, enter feedback to revise it, or type `q` to cancel.

After approval, flue-forge:

1. creates a Cloudflare Flue scaffold;
2. lets the builder implement the approved plan on the host filesystem;
3. runs `npm install`, TypeScript, Vite, and any configured local D1 migrations;
4. gives the builder up to three attempts to fix verification failures.

After a successful build, the prompt stays open. Enter feedback to have the same builder improve the generated agent and run the full verification cycle again. Type `q` and press Enter when you are finished.

This is a trusted local coding harness, not a security sandbox. Commands run with your user permissions. It does not deploy the generated project.

## Development

```sh
npm run typecheck
npm test
npm run build
```
