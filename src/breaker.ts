import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Gap, GapStatus, Location } from './types.ts';
import { SECRET_NAMES } from './config.ts';

export interface Target {
  file: string;
  startLine?: number;
  endLine?: number;
}

export interface RunOptions {
  timeoutMs?: number;
}

export interface Mutant {
  id: string;
  file: string;
  start: Location;
  end: Location;
  mutatorName: string;
  replacement: string;
  status: string;
  originalCode: string;
}

export interface ReportFile {
  language?: string;
  source: string;
  mutants: Array<{
    id: string;
    mutatorName: string;
    replacement: string;
    status: string;
    location: {
      start: Location;
      end: Location;
    };
    [key: string]: any;
  }>;
}

export interface Report {
  files: Record<string, ReportFile>;
  [key: string]: any;
}

export function parseReport(jsonInput: string | object): Mutant[] {
  let report: any;
  try {
    report = typeof jsonInput === 'string' ? JSON.parse(jsonInput) : jsonInput;
  } catch (err) {
    throw new Error(`Failed to parse mutation report JSON: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!report || typeof report !== 'object' || !report.files || typeof report.files !== 'object') {
    throw new Error('Invalid mutation report: missing "files" object');
  }

  const allMutants: Mutant[] = [];

  for (const [filePath, fileObj] of Object.entries(report.files) as [string, any][]) {
    if (!fileObj || typeof fileObj.source !== 'string' || !Array.isArray(fileObj.mutants)) {
      throw new Error(`Invalid mutation report for file ${filePath}: missing source or mutants array`);
    }

    const sourceLines = fileObj.source.split(/\r?\n/);

    for (const m of fileObj.mutants) {
      if (!m.location || !m.location.start || !m.location.end || typeof m.mutatorName !== 'string' || typeof m.status !== 'string') {
        throw new Error(`Invalid mutant object in file ${filePath}`);
      }

      const start: Location = {
        line: Number(m.location.start.line),
        column: Number(m.location.start.column),
      };
      const end: Location = {
        line: Number(m.location.end.line),
        column: Number(m.location.end.column),
      };

      const startLineIdx = start.line - 1;
      const endLineIdx = end.line - 1;

      if (
        startLineIdx < 0 ||
        startLineIdx >= sourceLines.length ||
        endLineIdx < 0 ||
        endLineIdx >= sourceLines.length ||
        start.column < 1 ||
        end.column < 1
      ) {
        throw new Error(`Mutant location out of bounds for file ${filePath}: line ${start.line}-${end.line}`);
      }

      let originalCode = '';
      if (startLineIdx === endLineIdx) {
        const lineStr = sourceLines[startLineIdx];
        if (start.column - 1 > lineStr.length || end.column - 1 > lineStr.length) {
          throw new Error(`Mutant column out of bounds for file ${filePath}`);
        }
        originalCode = lineStr.substring(start.column - 1, end.column - 1);
      } else {
        const lines: string[] = [];
        lines.push(sourceLines[startLineIdx].substring(start.column - 1));
        for (let i = startLineIdx + 1; i < endLineIdx; i++) {
          lines.push(sourceLines[i]);
        }
        lines.push(sourceLines[endLineIdx].substring(0, end.column - 1));
        originalCode = lines.join('\n');
      }

      allMutants.push({
        id: String(m.id ?? ''),
        file: filePath,
        start,
        end,
        mutatorName: m.mutatorName,
        replacement: m.replacement ?? '',
        status: m.status,
        originalCode,
      });
    }
  }

  return allMutants;
}

export function findGaps(mutants: Mutant[]): Gap[] {
  const gaps: Gap[] = [];
  for (const m of mutants) {
    if (m.status === 'Survived' || m.status === 'NoCoverage') {
      gaps.push({
        file: m.file,
        start: m.start,
        end: m.end,
        mutatorName: m.mutatorName,
        replacement: m.replacement,
        originalCode: m.originalCode,
        status: m.status as GapStatus,
      });
    }
  }
  return gaps;
}

export async function runBreaker(
  rawRepoPath: string,
  targets: Target[],
  options: RunOptions = {}
): Promise<Mutant[]> {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new Error('runBreaker: targets list cannot be empty');
  }

  const repoPath = path.resolve(rawRepoPath);
  const reportsDir = path.join(repoPath, 'reports');
  const reportPath = path.join(reportsDir, 'mutation.json');

  // Delete any old reports/mutation.json first without swallowing unexpected errors
  try {
    if (fs.existsSync(reportPath)) {
      fs.rmSync(reportPath, { force: true });
    }
  } catch (err) {
    if ((err as any)?.code !== 'ENOENT') {
      throw err;
    }
  }

  const strykerBin = path.join(repoPath, 'node_modules', '.bin', 'stryker');
  if (!fs.existsSync(strykerBin)) {
    throw new Error(`StrykerJS not found at ${strykerBin}`);
  }

  const mutateArgs = targets.map((t) => {
    let start = t.startLine;
    let end = t.endLine;
    if (start === undefined) {
      // Without lines, whole file or glob is used. But if line range is needed or specified:
      // Prompt states: "Line ranges must be file:start-end, for example src/utils.ts:106-108. If only startLine is given, use start-start."
      // If neither is given, just file.
      return t.file;
    }
    if (end === undefined) {
      end = start;
    }
    return `${t.file}:${start}-${end}`;
  });

  const args = ['run', '--mutate', mutateArgs.join(','), '--reporters', 'json'];

  // Clean environment: remove SECRET_NAMES
  const env: Record<string, string | undefined> = { ...process.env };
  for (const secret of SECRET_NAMES) {
    delete env[secret];
  }

  const timeout = options.timeoutMs ?? 300_000;

  await new Promise<void>((resolve, reject) => {
    execFile(
      strykerBin,
      args,
      {
        cwd: repoPath,
        env: env as NodeJS.ProcessEnv,
        timeout,
        maxBuffer: 20 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (error.killed || error.signal === 'SIGTERM' || (error as any).code === 'ETIMEDOUT') {
            return reject(new Error(`Stryker execution timed out after ${timeout}ms`));
          }
          return reject(
            new Error(
              `Stryker execution failed: ${error.message}\nSTDOUT: ${stdout}\nSTDERR: ${stderr}`
            )
          );
        }
        resolve();
      }
    );
  });

  if (!fs.existsSync(reportPath)) {
    throw new Error(`Stryker completed but mutation report not found at ${reportPath}`);
  }

  let reportContent: string;
  try {
    reportContent = fs.readFileSync(reportPath, 'utf-8');
  } catch (err) {
    throw new Error(`Failed to read mutation report at ${reportPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  let reportJson: any;
  try {
    reportJson = JSON.parse(reportContent);
  } catch (err) {
    throw new Error(`Failed to parse mutation report JSON at ${reportPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  return parseReport(reportJson);
}
