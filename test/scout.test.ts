import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { buildQueue, loadOrBuildQueue } from '../src/scout.ts';
import type { Gap } from '../src/types.ts';
import type { Mutant } from '../src/breaker.ts';

function createTempGitRepo(): string {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scout-test-'));
  execSync('git init -b main', { cwd: tmpDir });
  execSync('git config user.name "Test User"', { cwd: tmpDir });
  execSync('git config user.email "test@example.com"', { cwd: tmpDir });
  return tmpDir;
}

describe('scout buildQueue & loadOrBuildQueue', () => {
  it('throws if git working tree is not clean', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'file.ts'), 'export const x = 1;');
    execSync('git add src/file.ts', { cwd: repo });
    execSync('git commit -m "Initial commit"', { cwd: repo });

    // Now make it dirty
    fs.writeFileSync(path.join(repo, 'src', 'file.ts'), 'export const x = 2;');

    await expect(buildQueue(repo, 2)).rejects.toThrow(/not clean/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('throws if HEAD is not main', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'file.ts'), 'export const x = 1;');
    execSync('git add src/file.ts', { cwd: repo });
    execSync('git commit -m "Initial commit"', { cwd: repo });
    execSync('git checkout -b feature', { cwd: repo });

    await expect(buildQueue(repo, 2)).rejects.toThrow(/HEAD is not main/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('throws if breaker returns zero mutants', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Init"', { cwd: repo });

    const fakeBreaker = async (): Promise<Mutant[]> => [];
    await expect(buildQueue(repo, 2, { breaker: fakeBreaker })).rejects.toThrow(/zero mutants/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('returns empty array if breaker returns mutants but zero gaps (e.g. all killed)', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Init"', { cwd: repo });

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
    const queue = await buildQueue(repo, 2, { breaker: fakeBreaker });
    expect(queue).toEqual([]);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('throws an error naming the file if gap has no blame entry', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'file.ts'), 'export const x = 1;\n');
    execSync('git add src/file.ts', { cwd: repo });
    execSync('git commit -m "Commit"', { cwd: repo });

    const fakeBreaker = async (): Promise<Mutant[]> => [
      {
        id: '1',
        file: 'src/file.ts',
        start: { line: 999, column: 1 },
        end: { line: 999, column: 5 },
        mutatorName: 'BinaryOperator',
        replacement: '-',
        status: 'Survived',
        originalCode: '+',
      },
    ];

    await expect(buildQueue(repo, 2, { breaker: fakeBreaker })).rejects.toThrow(/src\/file\.ts/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('loadOrBuildQueue builds, saves, and reuses queue', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Init"', { cwd: repo });

    let breakerCalls = 0;
    const fakeBreaker = async (): Promise<Mutant[]> => {
      breakerCalls++;
      return [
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
    };

    const stateFolder = path.join(repo, 'state');

    // First call builds and saves queue.json
    const queue1 = await loadOrBuildQueue(repo, 2, { breaker: fakeBreaker, stateFolder });
    expect(breakerCalls).toBe(1);
    expect(queue1.length).toBe(1);
    expect(fs.existsSync(path.join(stateFolder, 'queue.json'))).toBe(true);

    // Second call should reuse queue.json without calling breaker again
    const queue2 = await loadOrBuildQueue(repo, 2, { breaker: fakeBreaker, stateFolder });
    expect(breakerCalls).toBe(1); // Breaker not called again
    expect(queue2).toEqual(queue1);

    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('loadOrBuildQueue throws if queue.json has invalid JSON', async () => {
    const repo = createTempGitRepo();
    const stateFolder = path.join(repo, 'state');
    fs.mkdirSync(stateFolder, { recursive: true });
    fs.writeFileSync(path.join(stateFolder, 'queue.json'), 'not valid json', 'utf-8');

    await expect(loadOrBuildQueue(repo, 2, { stateFolder })).rejects.toThrow(/invalid json.*delete/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('loadOrBuildQueue throws if baseCommit differs from current main', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Commit 1"', { cwd: repo });

    const stateFolder = path.join(repo, 'state');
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

    // Build queue for Commit 1
    await loadOrBuildQueue(repo, 2, { breaker: fakeBreaker, stateFolder });

    // Now make Commit 2 (changes main)
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 2;\n');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Commit 2"', { cwd: repo });

    await expect(loadOrBuildQueue(repo, 2, { breaker: fakeBreaker, stateFolder })).rejects.toThrow(/baseCommit.*delete/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it('loadOrBuildQueue throws if maxGapsPerCase differs', async () => {
    const repo = createTempGitRepo();
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
    execSync('git add src/a.ts', { cwd: repo });
    execSync('git commit -m "Commit 1"', { cwd: repo });

    const stateFolder = path.join(repo, 'state');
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

    // Build queue with maxGapsPerCase = 2
    await loadOrBuildQueue(repo, 2, { breaker: fakeBreaker, stateFolder });

    // Try loading with maxGapsPerCase = 3
    await expect(loadOrBuildQueue(repo, 3, { breaker: fakeBreaker, stateFolder })).rejects.toThrow(/maxGapsPerCase.*delete/i);
    fs.rmSync(repo, { recursive: true, force: true });
  });
});
