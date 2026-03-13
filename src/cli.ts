#!/usr/bin/env node

import { Command } from 'commander';
import {
  runConfigGetCommand,
  runConfigListCommand,
  runConfigSetCommand,
  runConfigUnsetCommand
} from './configCommand.js';
import { runInitCommand } from './initCommand.js';
import { runDoctorCommand } from './doctorCommand.js';
import { runPlanCommand } from './planCommand.js';
import { runRunCommand, runResumeCommand } from './runCommand.js';
import { runBatch } from './orchestrator/batchRunner.js';
import type { FailureStrategy } from './orchestrator/batchRunner.js';
import { runStatusCommand } from './statusCommand.js';
import { runReportCommand } from './reportCommand.js';

const program = new Command();

program
  .name('miniorg')
  .description('MiniOrg software company simulator CLI')
  .showHelpAfterError('(use --help for additional command details)');

program
  .command('plan')
  .alias('prd')
  .description('Generate a structured PM plan JSON from a short idea prompt')
  .argument('[idea...]', 'Short description of what to build')
  .option(
    '--output <path>',
    'Path to write plan JSON output (default: .miniorg/plans/<task>-<timestamp>.json)'
  )
  .option('--overwrite', 'Overwrite output file if it already exists', false)
  .option('--no-questions', 'Disable interactive follow-up questions during plan discovery')
  .option('--verbose', 'Enable verbose logging', false)
  .action(
    async (
      ideaParts: string[],
      options: {
        output?: string;
        overwrite: boolean;
        questions: boolean;
        verbose: boolean;
      }
    ) => {
      const idea = ideaParts.join(' ').trim();
      await runPlanCommand({
        ...(idea.length > 0 ? { idea } : {}),
        ...(options.output !== undefined ? { outputPath: options.output } : {}),
        overwrite: options.overwrite,
        questions: options.questions,
        verbose: options.verbose
      });
    }
  );

program
  .command('init')
  .description('Create global MiniOrg configuration file if it does not exist')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(async (options: { configPath?: string }) => {
    await runInitCommand({
      ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
    });
  });

const configCommand = program
  .command('config')
  .description('Inspect and edit global MiniOrg config keys')
  .action(async () => {
    await runConfigListCommand();
  });

configCommand
  .command('list')
  .description('List all stored global config keys and their values')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(async (options: { configPath?: string }) => {
    await runConfigListCommand({
      ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
    });
  });

configCommand
  .command('get')
  .description('Get one global config key value')
  .argument('<key>', 'Config key to read')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(
    async (
      key: string,
      options: { configPath?: string }
    ) => {
      await runConfigGetCommand({
        key,
        ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
      });
    }
  );

configCommand
  .command('set')
  .description('Set one supported global config key')
  .argument('<key>', 'Config key to set')
  .argument('<value>', 'Value to persist')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(async (key: string, value: string, options: { configPath?: string }) => {
    await runConfigSetCommand({
      key,
      value,
      ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
    });
  });

configCommand
  .command('unset')
  .description('Unset one supported global config key')
  .argument('<key>', 'Config key to unset')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(async (key: string, options: { configPath?: string }) => {
    await runConfigUnsetCommand({
      key,
      ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
    });
  });

program
  .command('run')
  .description('Execute tickets through the agentic BUILD/VALIDATE workflow')
  .argument('[ticketFile]', 'Path to a JSON file containing tickets')
  .option('--ticket <title>', 'Create a single ad-hoc ticket from a title string')
  .option('--jira <query>', 'Pull tickets from Jira (not yet implemented)')
  .option('--validate', 'Run VALIDATE phase after BUILD for each ticket', false)
  .option(
    '--fail-strategy <strategy>',
    'Failure handling: skip-dependents, abort, continue',
    'skip-dependents'
  )
  .option('--max-turns <n>', 'Max agent turns per ticket for BUILD phase', parseInt)
  .option('--timeout <ms>', 'Timeout per ticket in milliseconds', parseInt)
  .option('--dry-run', 'Create queue and checkpoint without executing', false)
  .option('--verbose', 'Enable verbose logging', false)
  .action(
    async (
      ticketFile: string | undefined,
      options: {
        ticket?: string;
        jira?: string;
        validate: boolean;
        failStrategy: string;
        maxTurns?: number;
        timeout?: number;
        dryRun: boolean;
        verbose: boolean;
      }
    ) => {
      const cwd = process.cwd();
      const { queue } = await runRunCommand({
        ...(ticketFile !== undefined ? { ticketFile } : {}),
        ...(options.ticket !== undefined ? { ticket: options.ticket } : {}),
        ...(options.jira !== undefined ? { jira: options.jira } : {}),
        cwd,
        verbose: options.verbose
      });

      if (!options.dryRun) {
        await runBatch({
          queue,
          workspaceRoot: cwd,
          validate: options.validate,
          failureStrategy: options.failStrategy as FailureStrategy,
          ...(options.maxTurns !== undefined
            ? { maxTurnsPerTicket: options.maxTurns }
            : {}),
          ...(options.timeout !== undefined
            ? { timeoutMsPerTicket: options.timeout }
            : {}),
          checkpointBasePath: cwd
        });
      }
    }
  );

program
  .command('resume')
  .description('Resume a batch from the latest or specified checkpoint')
  .argument('[batchId]', 'Batch ID to resume (defaults to most recent)')
  .option('--validate', 'Run VALIDATE phase after BUILD for each ticket', false)
  .option(
    '--fail-strategy <strategy>',
    'Failure handling: skip-dependents, abort, continue',
    'skip-dependents'
  )
  .option('--max-turns <n>', 'Max agent turns per ticket for BUILD phase', parseInt)
  .option('--timeout <ms>', 'Timeout per ticket in milliseconds', parseInt)
  .option('--verbose', 'Enable verbose logging', false)
  .action(
    async (
      batchId: string | undefined,
      options: {
        validate: boolean;
        failStrategy: string;
        maxTurns?: number;
        timeout?: number;
        verbose: boolean;
      }
    ) => {
      const cwd = process.cwd();
      const { queue } = await runResumeCommand({
        ...(batchId !== undefined ? { batchId } : {}),
        cwd,
        verbose: options.verbose
      });

      await runBatch({
        queue,
        workspaceRoot: cwd,
        validate: options.validate,
        failureStrategy: options.failStrategy as FailureStrategy,
        ...(options.maxTurns !== undefined
          ? { maxTurnsPerTicket: options.maxTurns }
          : {}),
        ...(options.timeout !== undefined
          ? { timeoutMsPerTicket: options.timeout }
          : {}),
        checkpointBasePath: cwd
      });
    }
  );

program
  .command('status')
  .description('Show current batch progress from the latest checkpoint')
  .argument('[batchId]', 'Batch ID to check (defaults to most recent)')
  .action(async (batchId: string | undefined) => {
    await runStatusCommand({
      ...(batchId !== undefined ? { batchId } : {})
    });
  });

program
  .command('report')
  .description('Display the batch execution report')
  .argument('[batchId]', 'Batch ID to report (defaults to most recent)')
  .option('--json', 'Output raw JSON instead of markdown', false)
  .action(async (batchId: string | undefined, options: { json: boolean }) => {
    await runReportCommand({
      ...(batchId !== undefined ? { batchId } : {}),
      json: options.json
    });
  });

program
  .command('doctor')
  .description('Validate Claude CLI availability and config health')
  .option(
    '--config-path <path>',
    'Use a custom global config path (advanced/testing)'
  )
  .action(async (options: { configPath?: string }) => {
    const result = await runDoctorCommand({
      ...(options.configPath !== undefined ? { configPath: options.configPath } : {})
    });

    if (result.status === 'FAIL') {
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown CLI error';
  console.error(`[SUMMARY] FAIL ${message}`);
  process.exitCode = 1;
});
