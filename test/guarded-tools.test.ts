import {
  chmod,
  mkdir,
  readFile as readUtf8File,
  rm,
  writeFile as writeUtf8File
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { listTree, readFile, writeFile } from '../src/tools/filesystem.js';
import { createGitTools } from '../src/tools/git.js';
import { GuardrailError } from '../src/tools/guardrails.js';
import { run } from '../src/tools/runner.js';
import { isExecutionTimeoutError } from '../src/tools/timeouts.js';

const execFileAsync = promisify(execFile);

describe('guarded tool layer', () => {
  let workspaceRoot = '';

  beforeEach(async () => {
    workspaceRoot = join(tmpdir(), `us004-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    await mkdir(workspaceRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(workspaceRoot, { recursive: true, force: true });
  });

  it('writes, reads, and lists files within workspace', async () => {
    await writeFile(workspaceRoot, 'notes/todo.txt', 'ship it');
    const content = await readFile(workspaceRoot, 'notes/todo.txt');
    const tree = await listTree(workspaceRoot);

    expect(content).toBe('ship it');
    expect(tree).toEqual([
      { path: 'notes', type: 'directory' },
      { path: 'notes/todo.txt', type: 'file' }
    ]);
  });

  it('blocks writes outside workspace root', async () => {
    await expect(writeFile(workspaceRoot, '../escape.txt', 'blocked')).rejects.toThrow(GuardrailError);
    await expect(writeFile(workspaceRoot, '../escape.txt', 'blocked')).rejects.toThrow(
      /path escapes workspace root/
    );
  });

  it('runs allowed pnpm command and captures output', async () => {
    const packageJson = JSON.stringify(
      {
        name: 'runner-allowlist-fixture',
        version: '1.0.0',
        scripts: {
          test: 'node -e "console.log(\'runner-ok\')"'
        }
      },
      null,
      2
    );
    await writeUtf8File(join(workspaceRoot, 'package.json'), `${packageJson}\n`, 'utf8');

    const result = await run('pnpm test', workspaceRoot);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('runner-ok');
    expect(result.cwd).toBe(workspaceRoot);
  });

  it('blocks disallowed command with guardrail error', async () => {
    await expect(run('rm -rf /', workspaceRoot)).rejects.toThrow(GuardrailError);
    await expect(run('rm -rf /', workspaceRoot)).rejects.toThrow(/Guardrail blocked command/);
  });

  it('enforces process output size limits', async () => {
    const packageJson = JSON.stringify(
      {
        name: 'runner-output-limit-fixture',
        version: '1.0.0',
        scripts: {
          test: 'node -e "process.stdout.write(\'x\'.repeat(5000))"'
        }
      },
      null,
      2
    );
    await writeUtf8File(join(workspaceRoot, 'package.json'), `${packageJson}\n`, 'utf8');

    await expect(run('pnpm test', workspaceRoot, { maxOutputBytes: 1024 })).rejects.toThrow(
      /output exceeded 1024 bytes/
    );
  });

  it('times out an intentionally hanging command and does not leave orphaned children', async () => {
    const packageJson = JSON.stringify(
      {
        name: 'runner-timeout-fixture',
        version: '1.0.0',
        scripts: {
          test: `node -e "const { spawn } = require('node:child_process'); spawn(process.execPath, ['-e', \\"setTimeout(() => require('node:fs').writeFileSync('orphan.txt', 'alive'), 1500)\\\"], { stdio: 'ignore' }); setInterval(() => {}, 1000);"`
        }
      },
      null,
      2
    );
    await writeUtf8File(join(workspaceRoot, 'package.json'), `${packageJson}\n`, 'utf8');

    let timeoutError: unknown;
    try {
      await run('pnpm test', workspaceRoot, {
        workspaceRoot,
        timeoutMs: 200
      });
    } catch (error) {
      timeoutError = error;
    }

    expect(isExecutionTimeoutError(timeoutError)).toBe(true);
    const diagnostics = isExecutionTimeoutError(timeoutError)
      ? timeoutError.diagnostics
      : null;
    expect(diagnostics?.scope).toBe('command');
    expect(diagnostics?.target).toBe('pnpm test');
    expect(diagnostics?.timeoutMs).toBe(200);

    await sleep(1800);
    await expect(readUtf8File(join(workspaceRoot, 'orphan.txt'), 'utf8')).rejects.toThrow();
  });

  it('skips git operations when git is disabled', async () => {
    const git = createGitTools({
      workspaceRoot,
      enabled: false
    });

    const [initResult, statusResult, diffResult, commitResult] = await Promise.all([
      git.init(),
      git.status(),
      git.diff(),
      git.commit('skip commit')
    ]);

    for (const result of [initResult, statusResult, diffResult, commitResult]) {
      expect(result.skipped).toBe(true);
      expect(result.reason).toContain('--no-git');
      expect(result.exitCode).toBe(0);
    }
  });

  it('runs git init/status/diff/commit when enabled', async () => {
    const git = createGitTools({
      workspaceRoot,
      enabled: true
    });

    const initResult = await git.init();
    expect(initResult.exitCode).toBe(0);
    expect(initResult.skipped).toBe(false);

    await execFileAsync('git', ['config', 'user.email', 'miniorg@example.com'], { cwd: workspaceRoot });
    await execFileAsync('git', ['config', 'user.name', 'MiniOrg Bot'], { cwd: workspaceRoot });

    await writeUtf8File(join(workspaceRoot, 'tracked.txt'), 'line-one\n', 'utf8');
    await execFileAsync('git', ['add', 'tracked.txt'], { cwd: workspaceRoot });

    const commitResult = await git.commit('initial commit');
    expect(commitResult.exitCode).toBe(0);

    await writeUtf8File(join(workspaceRoot, 'tracked.txt'), 'line-one\nline-two\n', 'utf8');

    const statusResult = await git.status();
    expect(statusResult.exitCode).toBe(0);
    expect(statusResult.stdout).toContain('tracked.txt');

    const diffResult = await git.diff();
    expect(diffResult.exitCode).toBe(0);
    expect(diffResult.stdout).toContain('+line-two');

    const gitLog = await execFileAsync('git', ['log', '--oneline', '-1'], { cwd: workspaceRoot });
    expect(gitLog.stdout).toContain('initial commit');

    const fileContent = await readUtf8File(join(workspaceRoot, 'tracked.txt'), 'utf8');
    expect(fileContent).toContain('line-two');
  });

  it('enforces timeout controls for git subprocess wrappers', async () => {
    const git = createGitTools({
      workspaceRoot,
      enabled: true,
      timeoutMs: 200
    });
    const initResult = await git.init();
    expect(initResult.exitCode).toBe(0);

    await execFileAsync('git', ['config', 'user.email', 'miniorg@example.com'], { cwd: workspaceRoot });
    await execFileAsync('git', ['config', 'user.name', 'MiniOrg Bot'], { cwd: workspaceRoot });
    await writeUtf8File(join(workspaceRoot, 'tracked.txt'), 'line-one\n', 'utf8');
    await execFileAsync('git', ['add', 'tracked.txt'], { cwd: workspaceRoot });
    const hooksDir = join(workspaceRoot, '.git', 'hooks');
    await mkdir(hooksDir, { recursive: true });
    const preCommitPath = join(hooksDir, 'pre-commit');
    await writeUtf8File(preCommitPath, '#!/bin/sh\nwhile true; do\n  sleep 1\ndone\n', 'utf8');
    await chmod(preCommitPath, 0o755);

    let timeoutError: unknown;
    try {
      await git.commit('timeout commit');
    } catch (error) {
      timeoutError = error;
    }

    expect(isExecutionTimeoutError(timeoutError)).toBe(true);
    const diagnostics = isExecutionTimeoutError(timeoutError)
      ? timeoutError.diagnostics
      : null;
    expect(diagnostics?.scope).toBe('command');
    expect(diagnostics?.target).toBe('git -c user.name=MiniOrg Release Bot -c user.email=miniorg@example.com commit -m timeout commit --no-gpg-sign');
    expect(diagnostics?.timeoutMs).toBe(200);
  });
});
