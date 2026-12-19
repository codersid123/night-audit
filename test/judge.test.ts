import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { judgeCase } from '../src/judge.ts';
import type { Case } from '../src/types.ts';
import type { Mutant } from '../src/breaker.ts';

function createTempGitRepo(parentDir: string, name: string): string {
  const repoPath = path.join(parentDir, name);
  fs.mkdirSync(repoPath, { recursive: true });
  execSync('git init -b main', { cwd: repoPath });
  execSync('git config user.name "Test User"', { cwd: repoPath });
  execSync('git config user.email "test@example.com"', { cwd: repoPath });
  fs.mkdirSync(path.join(repoPath, 'src'), { recursive: true });
  fs.writeFileSync(path.join(repoPath, 'src', 'a.ts'), 'export const x = 1;\n');
  execSync('git add src/a.ts', { cwd: repoPath });
  execSync('git commit -m "Initial commit"', { cwd: repoPath });
  return repoPath;
}

describe('judgeCase', () => {
  it('passes all checks on success path', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-test-'));
    const workRoot = path.join(tmpDir, 'night-audit-work');
    const repo = createTempGitRepo(workRoot, 'ufo');

    const c: Case = {
      id: 'case-success',
      commit: 'abc1234',
      commitTitle: 'Init',
      commitDate: '2025-01-01',
      gaps: [
        {
          file: 'src/a.ts',
          start: { line: 1, column: 14 },
          end: { line: 1, column: 15 },
          mutatorName: 'BinaryOperator',
          replacement: '-',
          originalCode: '+',
          status: 'Survived',
        },
      ],
    };

    // Create test file
    const testDir = path.join(repo, 'test', 'night-audit');
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, 'case-success.test.ts'), 'test("passes", () => {});');

    const fakeBreaker = async (): Promise<Mutant[]> => [
      {
        id: '1',
        file: 'src/a.ts',
        start: { line: 1, column: 14 },
        end: { line: 1, column: 15 },
        mutatorName: 'BinaryOperator',
        replacement: '-',
        status: 'Killed',
        originalCode: '+',
      },
    ];

    const fakeRunner = async () => {};

    const result = await judgeCase(repo, c, {
      breaker: fakeBreaker,
      vitestRunner: fakeRunner,
      repeatCount: 2,
      workRoot,
    });

    expect(result.passed).toBe(true);
    expect(result.checks.length).toBe(4);
    expect(result.checks.every(ch => ch.passed)).toBe(true);
    expect(result.gaps?.[0].status).toBe('Killed');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails only_test_file if extra files are modified or untracked', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-test-'));
    const workRoot = path.join(tmpDir, 'night-audit-work');
    const repo = createTempGitRepo(workRoot, 'ufo');

    const c: Case = {
      id: 'case-fail-only',
      commit: 'abc1234',
      commitTitle: 'Init',
      commitDate: '2025-01-01',
      gaps: [],
    };

    // Create test file and an unauthorized extra file
    const testDir = path.join(repo, 'test', 'night-audit');
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, 'case-fail-only.test.ts'), '');
    fs.writeFileSync(path.join(repo, 'src', 'extra.ts'), '');

    const result = await judgeCase(repo, c, { workRoot });

    expect(result.passed).toBe(false);
    expect(result.checks[0].name).toBe('only_test_file');
    expect(result.checks[0].passed).toBe(false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails full_suite if test suite runner throws', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-test-'));
    const workRoot = path.join(tmpDir, 'night-audit-work');
    const repo = createTempGitRepo(workRoot, 'ufo');

    const c: Case = {
      id: 'case-fail-suite',
      commit: 'abc1234',
      commitTitle: 'Init',
      commitDate: '2025-01-01',
      gaps: [],
    };

    const testDir = path.join(repo, 'test', 'night-audit');
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, 'case-fail-suite.test.ts'), '');

    const fakeRunner = async (_rPath: string, testFile?: string) => {
      if (!testFile) {
        throw new Error('Full suite failed');
      }
    };

    const result = await judgeCase(repo, c, {
      vitestRunner: fakeRunner,
      workRoot,
    });

    expect(result.passed).toBe(false);
    const suiteCheck = result.checks.find(ch => ch.name === 'full_suite');
    expect(suiteCheck?.passed).toBe(false);
    expect(suiteCheck?.reason).toContain('Full test suite failed');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails gaps_killed when the test file passes but the gap is still Survived (test seen today)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-test-'));
    const workRoot = path.join(tmpDir, 'night-audit-work');
    const repo = createTempGitRepo(workRoot, 'ufo');

    const c: Case = {
      id: 'case-survived',
      commit: 'abc1234',
      commitTitle: 'Init',
      commitDate: '2025-01-01',
      gaps: [
        {
          file: 'src/a.ts',
          start: { line: 1, column: 14 },
          end: { line: 1, column: 15 },
          mutatorName: 'BinaryOperator',
          replacement: '-',
          originalCode: '+',
          status: 'Survived',
        },
      ],
    };

    const testDir = path.join(repo, 'test', 'night-audit');
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, 'case-survived.test.ts'), 'test("passes", () => {});');

    const fakeBreaker = async (): Promise<Mutant[]> => [
      {
        id: '1',
        file: 'src/a.ts',
        start: { line: 1, column: 14 },
        end: { line: 1, column: 15 },
        mutatorName: 'BinaryOperator',
        replacement: '-',
        status: 'Survived',
        originalCode: '+',
      },
    ];

    const fakeRunner = async () => {};

    const result = await judgeCase(repo, c, {
      breaker: fakeBreaker,
      vitestRunner: fakeRunner,
      workRoot,
    });

    expect(result.passed).toBe(false);
    const gapCheck = result.checks.find(ch => ch.name === 'gaps_killed');
    expect(gapCheck?.passed).toBe(false);
    expect(gapCheck?.reason).toContain('src/a.ts');
    expect(gapCheck?.reason).toContain('Survived');
    expect(result.gaps?.[0].status).toBe('Survived');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fails not_flaky if test runner fails during repetition', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'judge-test-'));
    const workRoot = path.join(tmpDir, 'night-audit-work');
    const repo = createTempGitRepo(workRoot, 'ufo');

    const c: Case = {
      id: 'case-flaky',
      commit: 'abc1234',
      commitTitle: 'Init',
      commitDate: '2025-01-01',
      gaps: [
        {
          file: 'src/a.ts',
          start: { line: 1, column: 14 },
          end: { line: 1, column: 15 },
          mutatorName: 'BinaryOperator',
          replacement: '-',
          originalCode: '+',
          status: 'Survived',
        },
      ],
    };

    const testDir = path.join(repo, 'test', 'night-audit');
    fs.mkdirSync(testDir, { recursive: true });
    fs.writeFileSync(path.join(testDir, 'case-flaky.test.ts'), 'test("passes", () => {});');

    const fakeBreaker = async (): Promise<Mutant[]> => [
      {
        id: '1',
        file: 'src/a.ts',
        start: { line: 1, column: 14 },
        end: { line: 1, column: 15 },
        mutatorName: 'BinaryOperator',
        replacement: '-',
        status: 'Killed',
        originalCode: '+',
      },
    ];

    let runCount = 0;
    const fakeRunner = async (_rPath: string, testFile?: string) => {
      if (testFile) {
        runCount++;
        if (runCount === 3) {
          throw new Error('Flaky failure on run 3');
        }
      }
    };

    const result = await judgeCase(repo, c, {
      breaker: fakeBreaker,
      vitestRunner: fakeRunner,
      repeatCount: 5,
      workRoot,
    });

    expect(result.passed).toBe(false);
    const flakyCheck = result.checks.find(ch => ch.name === 'not_flaky');
    expect(flakyCheck?.passed).toBe(false);
    expect(flakyCheck?.reason).toContain('Flaky failure');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
