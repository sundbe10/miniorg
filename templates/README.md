# Template Baselines

MiniOrg ships with two validated project baselines:

- `node-cli`
- `node-api`

Each template is an independent TypeScript project with its own `lint`,
`typecheck`, `test`, and `build` scripts.

## Validate `node-cli`

```bash
cd templates/node-cli
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

## Validate `node-api`

```bash
cd templates/node-api
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```
