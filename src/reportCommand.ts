import {
  findLatestReport,
  formatBatchReportMarkdown,
  loadBatchReport
} from './orchestrator/batchReport.js';

export type ReportCommandOptions = {
  batchId?: string;
  json?: boolean;
  cwd?: string;
  output?: NodeJS.WritableStream;
};

export async function runReportCommand(
  options: ReportCommandOptions = {}
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const output = options.output ?? process.stdout;

  let batchId: string;
  if (options.batchId !== undefined) {
    batchId = options.batchId;
  } else {
    const latest = await findLatestReport(cwd);
    if (latest === undefined) {
      throw new Error('No reports found. Run `miniorg run` first.');
    }
    batchId = latest;
  }

  const report = await loadBatchReport(batchId, cwd);

  if (options.json === true) {
    output.write(JSON.stringify(report, null, 2).concat('\n'));
  } else {
    output.write(formatBatchReportMarkdown(report));
  }
}
