# Global Config Storage Contract

This document defines the global config baseline for MiniOrg.

## Goals

- Keep one stable, versioned JSON contract for user-level CLI configuration.
- Ensure config loading behaves deterministically across platforms.
- Preserve unknown fields so newer config producers stay forward-compatible with older readers.

## Config Location Strategy

The global config file is always named `config.json`.

- Linux/macOS primary: `$XDG_CONFIG_HOME/miniorg/config.json`
- Linux/macOS fallback: `~/.config/miniorg/config.json`
- Windows primary: `%APPDATA%/miniorg/config.json`
- Windows fallback: `~/AppData/Roaming/miniorg/config.json`

Implementation reference: `src/config/globalConfig.ts` (`resolveGlobalConfigPath`).

## Schema (Version 1)

```json
{
  "version": 1,
  "updatedAt": "2026-03-06T00:00:00.000Z",
  "values": {
    "MY_SETTING": "some-value"
  }
}
```

Rules:

- `version` must be `1` for this contract.
- `updatedAt` must be an ISO-8601 timestamp with offset.
- `values` is a generic key-value store. Unknown keys are preserved via `.passthrough()`.
- Unknown top-level fields are preserved.

Implementation reference: `GlobalConfigSchema` in `src/config/globalConfig.ts`.

## Error Behavior

`readGlobalConfig` emits deterministic `GlobalConfigError` codes with remediation text:

- `GLOBAL_CONFIG_INVALID_JSON`: backup invalid file and rerun `miniorg init`.
- `GLOBAL_CONFIG_SCHEMA_VERSION_MISMATCH`: upgrade CLI or backup file + rerun `miniorg init`.
- `GLOBAL_CONFIG_SCHEMA_VALIDATION_FAILED`: fix schema or backup file + rerun `miniorg init`.
- `GLOBAL_CONFIG_NOT_FOUND`: emitted only when bootstrap is disabled.
- `GLOBAL_CONFIG_IO_ERROR`: filesystem permission/access failures.

## Bootstrap + Write Behavior

- Missing file defaults to bootstrap mode (`readGlobalConfig` creates a versioned skeleton file).
- `writeGlobalConfig` validates and writes pretty-printed JSON, updating `updatedAt`.
- Unknown fields are retained when writing previously-read config objects.

## Why This Shape

- Version pinning gives deterministic upgrade/error paths as the config evolves.
- Preserving unknown fields avoids destructive writes during mixed-version usage.
- Bootstrap-on-missing enables first-time setup workflows without manual file creation.
- Deterministic errors enable future `doctor` and `init` commands to provide actionable recovery steps.

## Tests

Covered in `test/global-config.test.ts`:

- valid read with unknown-field preservation
- missing file bootstrap creation
- invalid JSON and schema version mismatch failures
- cross-platform path resolution
- validated write behavior with timestamp updates

## CLI Workflow

Recommended command flow:

1. `miniorg doctor`
2. `miniorg plan "Build a local todo CLI"`
3. `miniorg run` (auto-discovers plans) or `miniorg run tickets.json`

Ongoing maintenance:

- `miniorg config list`
- `miniorg config get <key>`
- `miniorg config set <key> <value>`
- `miniorg config unset <key>`

## Failure Remediation Commands

- Corrupt config JSON:
  backup file (`mv <config-path> <config-path>.bak`) then rerun `miniorg init`.
