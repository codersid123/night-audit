import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execSync } from 'node:child_process';
import { prepareRepo, writeJob, runTirion } from '../src/tirion.ts';
import type { Case } from '../src/types.ts';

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

describe('tirion module', () => {
  describe('prepareRepo', () => {
    it('refuses a path outside night-audit-work/', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const workRoot = path.join(tmpDir, 'night-audit-work');
      const outsideRepo = path.join(tmpDir, 'other-dir');
      fs.mkdirSync(outsideRepo, { recursive: true });

      await expect(prepareRepo(outsideRepo, 'case-1', { workRoot })).rejects.toThrow(/strictly inside night-audit-work/i);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('refuses a path like night-audit-work-old', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const workRoot = path.join(tmpDir, 'night-audit-work');
      const workOldRepo = path.join(tmpDir, 'night-audit-work-old');
      fs.mkdirSync(workOldRepo, { recursive: true });

      await expect(prepareRepo(workOldRepo, 'case-1', { workRoot })).rejects.toThrow(/strictly inside night-audit-work/i);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('prepareRepo cleaning a dirty temporary repo', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const workRoot = path.join(tmpDir, 'night-audit-work');
      const repo = createTempGitRepo(workRoot, 'ufo');

      // Make repository dirty: create untracked file and modify tracked file
      fs.writeFileSync(path.join(repo, 'untracked.txt'), 'secret');
      fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export const x = 999;\n');

      await prepareRepo(repo, 'case-42', { workRoot });

      // Check untracked file is gone
      expect(fs.existsSync(path.join(repo, 'untracked.txt'))).toBe(false);

      // Check tracked file changes are reverted
      const content = fs.readFileSync(path.join(repo, 'src', 'a.ts'), 'utf-8');
      expect(content).toBe('export const x = 1;\n');

      // Check branch is night-audit/case-42
      const branchOutput = execSync('git branch --show-current', { cwd: repo, encoding: 'utf-8' });
      expect(branchOutput.trim()).toBe('night-audit/case-42');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('writeJob', () => {
    it('the job file with rules before gaps and caseId replaced', () => {
      const c: Case = {
        id: 'my-case-123',
        commit: 'abc1234',
        commitTitle: 'Fix bug',
        commitDate: '2025-01-01',
        gaps: [
          {
            file: 'src/a.ts',
            start: { line: 10, column: 1 },
            end: { line: 12, column: 5 },
            mutatorName: 'BinaryOperator',
            replacement: '-',
            originalCode: '+',
            status: 'Survived',
          },
        ],
      };

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const jobPath = writeJob(c, tmpDir);
      expect(fs.existsSync(jobPath)).toBe(true);

      const content = fs.readFileSync(jobPath, 'utf-8');
      
      // Rules before gaps
      const rulesIdx = content.indexOf('Write vitest tests in test/night-audit/my-case-123.test.ts only');
      const gapsIdx = content.indexOf('Gaps:');
      expect(rulesIdx).toBeGreaterThanOrEqual(0);
      expect(gapsIdx).toBeGreaterThan(rulesIdx);

      // caseId replaced in rules
      expect(content).toContain('test/night-audit/my-case-123.test.ts');

      // Start and end lines included
      expect(content).toContain('Start Line: 10');
      expect(content).toContain('End Line: 12');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('includes analyst ideas under Hints from the analyst when provided', () => {
      const c: Case = {
        id: 'my-case-hints',
        commit: 'abc1234',
        commitTitle: 'Fix bug',
        commitDate: '2025-01-01',
        gaps: [
          {
            file: 'src/a.ts',
            start: { line: 10, column: 1 },
            end: { line: 12, column: 5 },
            mutatorName: 'BinaryOperator',
            replacement: '-',
            originalCode: '+',
            status: 'Survived',
          },
        ],
      };

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const analystIdeas = [
        { gap: 0, risk: 'high' as const, input: 'foo', originalResult: 'a', changedResult: 'b', why: 'changes output' }
      ];
      const jobPath = writeJob(c, tmpDir, [], analystIdeas);
      const content = fs.readFileSync(jobPath, 'utf-8');

      expect(content).toContain('Hints from the analyst. They may be wrong. The judge will check your test.');
      expect(content).toContain('Gap 0');
      expect(content).toContain('changes output');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });

  describe('runTirion', () => {
    const fixturePath = path.resolve('test/fixtures/tirion-result.json');
    const fixtureContent = fs.readFileSync(fixturePath, 'utf-8');

    it('exit 0', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');

      const script = `#!/usr/bin/env node
console.log(${JSON.stringify(fixtureContent)});
process.exit(0);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      const res = await runTirion('/tmp/repo', '/tmp/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      expect(res.status).toBe('done');
      expect(res.exitCode).toBe(0);
      expect(res.classification).toBe('success');
      expect(res.costUsd).toBe(4194 / 1000000);
      expect(res.inputTokens).toBe(18287);
      expect(res.outputTokens).toBe(241);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('exit 1', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');

      const errorFixture = JSON.stringify({
        exit_classification: 'failure',
        error: 'Task failed',
        usage: { session: { estimated_usd_micros: 500, input_tokens: 10, output_tokens: 5 } },
      });

      const script = `#!/usr/bin/env node
console.log(${JSON.stringify(errorFixture)});
process.exit(1);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      const res = await runTirion('/tmp/repo', '/tmp/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      expect(res.status).toBe('failed');
      expect(res.exitCode).toBe(1);
      expect(res.error).toBe('Task failed');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('exit 75', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');

      const retryFixture = JSON.stringify({
        exit_classification: 'retry',
        error: 'Rate limit',
        usage: { session: { estimated_usd_micros: 100, input_tokens: 2, output_tokens: 1 } },
      });

      const script = `#!/usr/bin/env node
console.log(${JSON.stringify(retryFixture)});
process.exit(75);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      const res = await runTirion('/tmp/repo', '/tmp/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      expect(res.status).toBe('retry_later');
      expect(res.exitCode).toBe(75);
      expect(res.error).toBe('Rate limit');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('exit 143', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');

      const timeoutFixture = JSON.stringify({
        exit_classification: 'timeout',
        usage: { session: { estimated_usd_micros: 200, input_tokens: 4, output_tokens: 2 } },
      });

      const script = `#!/usr/bin/env node
console.log(${JSON.stringify(timeoutFixture)});
process.exit(143);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      const res = await runTirion('/tmp/repo', '/tmp/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      expect(res.status).toBe('timeout');
      expect(res.exitCode).toBe(143);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('invalid JSON', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');

      const script = `#!/usr/bin/env node
console.log('not valid json output');
process.exit(0);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      const res = await runTirion('/tmp/repo', '/tmp/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      expect(res.status).toBe('done');
      expect(res.exitCode).toBe(0);
      expect(res.error).toContain('Failed to parse tirion stdout as JSON');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('the exact arguments', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');
      const argsPath = path.join(tmpDir, 'args.json');

      const script = `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(process.argv.slice(2)));
console.log(${JSON.stringify(fixtureContent)});
process.exit(0);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      await runTirion('/my/repo/path', '/my/job/path.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });

      const args = JSON.parse(fs.readFileSync(argsPath, 'utf-8'));
      expect(args).toEqual([
        '--prompt',
        '@/my/job/path.md',
        '--cd',
        '/my/repo/path',
        '--access',
        'workspace',
        '--prompt-permission-mode',
        'fail-on-ask',
        '--max-model-requests',
        '25',
        '--timeout',
        '900',
        '--format',
        'result-json',
        '--quiet',
        '--no-subagents',
        '--no-memory-auto-save',
      ]);

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('the model flags only when both settings are set', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');
      const argsPath = path.join(tmpDir, 'args.json');

      const script = `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(argsPath)}, JSON.stringify(process.argv.slice(2)));
console.log(${JSON.stringify(fixtureContent)});
process.exit(0);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      // Neither set -> no model flags
      await runTirion('/repo', '/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '' },
      });
      let args = JSON.parse(fs.readFileSync(argsPath, 'utf-8'));
      expect(args).not.toContain('--build-provider-profile');
      expect(args.includes('--build-base-model')).toBe(false);

      // Only profile set -> no model flags
      await runTirion('/repo', '/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '', TIRION_PROVIDER_PROFILE: 'prof' },
      });
      args = JSON.parse(fs.readFileSync(argsPath, 'utf-8'));
      expect(args).not.toContain('--build-provider-profile');

      // Only model set -> no model flags
      await runTirion('/repo', '/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '', TIRION_MODEL: 'mod' },
      });
      args = JSON.parse(fs.readFileSync(argsPath, 'utf-8'));
      expect(args).not.toContain('--build-base-model');

      // Both set -> includes model flags
      await runTirion('/repo', '/job.md', {
        tirionPath: fakeBin,
        env: { PATH: process.env.PATH ?? '', TIRION_PROVIDER_PROFILE: 'prof', TIRION_MODEL: 'mod' },
      });
      args = JSON.parse(fs.readFileSync(argsPath, 'utf-8'));
      expect(args).toContain('--build-provider-profile');
      expect(args).toContain('prof');
      expect(args).toContain('--build-base-model');
      expect(args).toContain('mod');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('GITHUB_TOKEN and SONAR_TOKEN not passed', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
      const fakeBin = path.join(tmpDir, 'fake-tirion.mjs');
      const envPath = path.join(tmpDir, 'env.json');

      const script = `#!/usr/bin/env node
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(envPath)}, JSON.stringify(process.env, null, 2));
console.log(${JSON.stringify(fixtureContent)});
process.exit(0);
`;
      fs.writeFileSync(fakeBin, script, 'utf-8');
      fs.chmodSync(fakeBin, 0o755);

      await runTirion('/repo', '/job.md', {
        tirionPath: fakeBin,
        env: {
          PATH: process.env.PATH ?? '',
          GITHUB_TOKEN: 'secret-github-token',
          SONAR_TOKEN: 'secret-sonar-token',
          TIRION_ALLOWED: 'yes',
        },
      });

      const envObj = JSON.parse(fs.readFileSync(envPath, 'utf-8'));
      expect(envObj.GITHUB_TOKEN).toBeUndefined();
      expect(envObj.SONAR_TOKEN).toBeUndefined();
      expect(envObj.TIRION_ALLOWED).toBe('yes');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });
  });
});
