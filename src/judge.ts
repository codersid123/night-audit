import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Case, Gap, JudgeResult, CheckDetail, GapStatus } from './types.ts';
import { runBreaker, type Target, type Mutant, type RunOptions } from './breaker.ts';
import { resetRepo } from './repo.ts';
import { SECRET_NAMES } from './config.ts';

const execFileAsync = promisify(execFile);

export interface JudgeOptions {
  breaker?: (repoPath: string, targets: Target[], options?: RunOptions) => Promise<Mutant[]>;
  vitestRunner?: (repoPath: string, testFile?: string, options?: { timeoutMs?: number }) => Promise<void>;
  repeatCount?: number;
  workRoot?: string;
}

function getCleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const secret of SECRET_NAMES) {
    delete env[secret];
  }
  return env;
}

export async function judgeCase(
  rawRepoPath: string,
  c: Case,
  options: JudgeOptions = {}
): Promise<JudgeResult> {
  const repoPath = path.resolve(rawRepoPath);
  const testFileRel = path.join('test', 'night-audit', `${c.id}.test.ts`);
  const testFileAbs = path.join(repoPath, testFileRel);

  const checks: CheckDetail[] = [];
  let updatedGaps: Gap[] = c.gaps.map(g => ({ ...g, status: 'Survived' as GapStatus }));

  async function failCheck(name: string, reason: string): Promise<JudgeResult> {
    checks.push({ name, passed: false, reason });
    try {
      await resetRepo(repoPath, { workRoot: options.workRoot });
    } catch {
      // ignore reset failure if repo path check fails or git error
    }
    return {
      passed: false,
      checks,
      gaps: updatedGaps,
    };
  }

  // 1. only_test_file check
  try {
    if (!fs.existsSync(testFileAbs)) {
      return await failCheck('only_test_file', `Test file ${testFileRel} does not exist`);
    }

    // Check HEAD equals main (no commits made)
    const { stdout: headOut } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: repoPath });
    const { stdout: mainOut } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repoPath });
    if (headOut.trim() !== mainOut.trim()) {
      return await failCheck('only_test_file', 'HEAD has diverged from main (commits were made)');
    }

    // Check status --porcelain --untracked-files=all: only testFileRel should be changed/untracked
    const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: repoPath });
    const statusLines = statusOut.trim() === '' ? [] : statusOut.trim().split('\n');

    for (const line of statusLines) {
      const filePath = line.substring(3).trim();
      const normalizedPath = path.normalize(filePath);
      const normalizedTestRel = path.normalize(testFileRel);
      if (normalizedPath !== normalizedTestRel) {
        return await failCheck('only_test_file', `Unexpected modified or untracked file: ${filePath}`);
      }
    }

    checks.push({ name: 'only_test_file', passed: true, reason: 'Only the designated test file was modified/created.' });
  } catch (err) {
    return await failCheck('only_test_file', `Failed to verify git status: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. full_suite check (timeout: 5 minutes = 300,000ms)
  try {
    const vitestBin = path.join(repoPath, 'node_modules', '.bin', 'vitest');
    const runner = options.vitestRunner ?? (async (rPath, tFile, opts) => {
      const bin = fs.existsSync(vitestBin) ? vitestBin : 'npx';
      const args = bin === 'npx' ? ['vitest', 'run'] : ['run'];
      if (tFile) args.push(tFile);
      await execFileAsync(bin, args, {
        cwd: rPath,
        env: getCleanEnv() as NodeJS.ProcessEnv,
        timeout: opts?.timeoutMs ?? 300_000,
      });
    });

    await runner(repoPath, undefined, { timeoutMs: 300_000 });
    checks.push({ name: 'full_suite', passed: true, reason: 'Full vitest test suite passed successfully.' });
  } catch (err) {
    return await failCheck('full_suite', `Full test suite failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 3. gaps_killed check (timeout: 10 minutes = 600,000ms)
  try {
    const breakerFn = options.breaker ?? runBreaker;
    const targets: Target[] = c.gaps.map(g => ({
      file: g.file,
      startLine: g.start.line,
      endLine: g.end.line,
    }));

    const mutants = await breakerFn(repoPath, targets, { timeoutMs: 600_000 });

    updatedGaps = c.gaps.map(gap => {
      const mutant = mutants.find(m =>
        m.file === gap.file &&
        m.start.line === gap.start.line &&
        m.start.column === gap.start.column &&
        m.end.line === gap.end.line &&
        m.end.column === gap.end.column &&
        m.mutatorName === gap.mutatorName &&
        m.replacement === gap.replacement
      );

      const status: GapStatus = mutant ? (mutant.status === 'Killed' ? 'Killed' : (mutant.status === 'NoCoverage' ? 'NoCoverage' : 'Survived')) : 'Survived';
      return {
        ...gap,
        status,
      };
    });

    const killedCount = updatedGaps.filter(g => g.status === 'Killed').length;
    if (killedCount === 0) {
      const firstSurvivingGap = c.gaps[0];
      const gapDesc = firstSurvivingGap ? `Gap in ${firstSurvivingGap.file} at line ${firstSurvivingGap.start.line} (${firstSurvivingGap.mutatorName})` : 'Case gaps';
      return await failCheck('gaps_killed', `${gapDesc} status is Survived (not Killed); at least one gap must be Killed.`);
    }

    checks.push({ name: 'gaps_killed', passed: true, reason: `${killedCount} gap(s) killed successfully.` });
  } catch (err) {
    return await failCheck('gaps_killed', `Breaker execution failed: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 4. not_flaky check (timeout per run: 2 minutes = 120,000ms)
  try {
    const repeatCount = options.repeatCount ?? 10;
    const vitestBin = path.join(repoPath, 'node_modules', '.bin', 'vitest');
    const runner = options.vitestRunner ?? (async (rPath, tFile, opts) => {
      const bin = fs.existsSync(vitestBin) ? vitestBin : 'npx';
      const args = bin === 'npx' ? ['vitest', 'run'] : ['run'];
      if (tFile) args.push(tFile);
      await execFileAsync(bin, args, {
        cwd: rPath,
        env: getCleanEnv() as NodeJS.ProcessEnv,
        timeout: opts?.timeoutMs ?? 120_000,
      });
    });

    for (let i = 0; i < repeatCount; i++) {
      await runner(repoPath, testFileRel, { timeoutMs: 120_000 });
    }

    checks.push({ name: 'not_flaky', passed: true, reason: `New test passed consistently across ${repeatCount} runs.` });
  } catch (err) {
    return await failCheck('not_flaky', `Test flakiness detected (failed during repetition): ${err instanceof Error ? err.message : String(err)}`);
  }

  return {
    passed: true,
    checks,
    gaps: updatedGaps,
  };
}
