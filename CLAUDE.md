# AK Notifier

The build plan is `PLAN.md`. These working rules are copied from its section 1.

## Working rules

1. Build one phase at a time, in order. At the end of a phase, run its checks, show the owner the result, and stop until they say to continue.
2. Never ask the owner to paste a key, token or password into chat. They go in `.env` on the server, which is git-ignored. Keep `.env.example` current.
3. Everything must run without real keys. Each source has saved sample responses in `fixtures/`, and `npm run demo` drives the whole bot from them.
4. Tests never call a live service.
5. Before coding a source, open its current docs and confirm the endpoint, limit and login method in section 5. If something has changed, say so before working around it.
6. The server also runs the owner's Jellyfin. Do not touch Jellyfin's files, containers, ports or settings. Do not reboot the machine or upgrade system packages without asking.
7. The card designs are approved. Match the files in `design/cards/`, and do not restyle them. After any card change, render it to PNG, open it, and compare it side by side with the matching file before calling it finished.

## Commands

| Command             | What it does                                       |
| ------------------- | -------------------------------------------------- |
| `npm run check`     | Lint, format check, type check and tests, as in CI |
| `npm run lint`      | ESLint, with type-aware rules                      |
| `npm run lint:sh`   | ShellCheck on `scripts/*.sh`                       |
| `npm run format`    | Prettier (skips `brand/`, `design/` and `PLAN.md`) |
| `npm run typecheck` | `tsc --noEmit`                                     |
| `npm test`          | Vitest                                             |
| `npm run build`     | Compile `src/` to `dist/`                          |
| `npm start`         | Run `dist/index.js`                                |

## Notes

- Node 24 (see `.nvmrc`). TypeScript stays on 6.0 until typescript-eslint supports 7.
- `brand/` and `design/` are supplied and approved. `test/supplied-assets.test.ts` fails if any of
  their files change. Refresh `test/supplied-assets.sha256` only when the owner supplies a new version.
- `scripts/server-check.sh` must stay read-only and must never print a secret.
  `test/server-check.test.ts` enforces both.
