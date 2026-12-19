import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readGapContext } from '../src/context.ts';
import type { Gap } from '../src/types.ts';

describe('context module', () => {
  it('throws an error naming the file and line when file is missing', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-test-'));
    const gap: Gap = {
      file: 'src/nonexistent.ts',
      start: { line: 10, column: 1 },
      end: { line: 12, column: 1 },
      mutatorName: 'BinaryOperator',
      replacement: '-',
      originalCode: '+',
      status: 'Survived',
    };

    expect(() => readGapContext(tmpDir, gap)).toThrow(/src\/nonexistent\.ts.*10/);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('throws an error naming the file and line when line is outside file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-test-'));
    const filePath = path.join(tmpDir, 'src', 'small.ts');
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, 'line 1\nline 2\n');

    const gap: Gap = {
      file: 'src/small.ts',
      start: { line: 100, column: 1 },
      end: { line: 101, column: 1 },
      mutatorName: 'BinaryOperator',
      replacement: '-',
      originalCode: '+',
      status: 'Survived',
    };

    expect(() => readGapContext(tmpDir, gap)).toThrow(/100.*src\/small\.ts/);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
