# CLI Help Snapshots

These files are canonical `--help` snapshots used by tests in
`test/cli-help-snapshots.test.ts`:

- `docs/help/miniorg-help.txt`
- `docs/help/miniorg-init-help.txt`
- `docs/help/miniorg-config-help.txt`
- `docs/help/miniorg-doctor-help.txt`

To refresh snapshots after intentional CLI help changes, run:

```bash
pnpm exec tsx src/cli.ts --help > docs/help/miniorg-help.txt
pnpm exec tsx src/cli.ts init --help > docs/help/miniorg-init-help.txt
pnpm exec tsx src/cli.ts config --help > docs/help/miniorg-config-help.txt
pnpm exec tsx src/cli.ts doctor --help > docs/help/miniorg-doctor-help.txt
```
