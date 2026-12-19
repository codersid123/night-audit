import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { judgeFeedback } from '../src/feedback.ts';
import { writeJob } from '../src/tirion.ts';
import type { JudgeResult, Case } from '../src/types.ts';

describe('feedback module', () => {
  it('judgeFeedback extracts failed check reasons and unkilled gaps', () => {
    const result: JudgeResult = {
      passed: false,
      checks: [
        { name: 'only_test_file', passed: true, reason: 'OK' },
        { name: 'gaps_killed', passed: false, reason: 'Breaker execution failed: timeout' },
      ],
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
        {
          file: 'src/a.ts',
          start: { line: 20, column: 1 },
          end: { line: 22, column: 5 },
          mutatorName: 'BinaryOperator',
          replacement: '*',
          originalCode: '+',
          status: 'Killed',
        },
      ],
    };

    const feedback = judgeFeedback(result);
    expect(feedback).toContain('Breaker execution failed: timeout');
    expect(
      feedback.some(
        line =>
          line.includes('File: src/a.ts') &&
          line.includes('Line: 10') &&
          line.includes('Status: Survived')
      )
    ).toBe(true);
    // Killed gap should not be included
    expect(
      feedback.some(
        line =>
          line.includes('Replacement: *') && line.includes('Status: Killed')
      )
    ).toBe(false);
  });
});

describe('writeJob with feedback', () => {
  it('includes feedback section after gaps when provided', () => {
    const c: Case = {
      id: 'case-fb',
      commit: 'abc',
      commitTitle: 'Test commit',
      commitDate: '2025-01-01',
      gaps: [
        {
          file: 'src/b.ts',
          start: { line: 5, column: 1 },
          end: { line: 6, column: 1 },
          mutatorName: 'Return',
          replacement: 'false',
          originalCode: 'true',
          status: 'Survived',
        },
      ],
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
    const feedbackList = [
      'Breaker failed',
      'File: src/b.ts, Line: 5, Status: Survived',
    ];
    const jobPath = writeJob(c, tmpDir, feedbackList);

    const content = fs.readFileSync(jobPath, 'utf-8');
    expect(content).toContain('Gaps:');
    expect(content).toContain('A previous attempt failed. The judge found:');
    expect(content).toContain('Breaker failed');
    expect(content).toContain('File: src/b.ts, Line: 5, Status: Survived');
    expect(content).toContain(
      'Find inputs where the original code and the replacement give different results. Change only the test file.'
    );

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
