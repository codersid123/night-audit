import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseReport, findGaps, runBreaker } from '../src/breaker.ts';

describe('breaker', () => {
  it('parses test/fixtures/mutation.json and finds 6 mutants and 2 gaps', () => {
    const fixturePath = path.resolve('test/fixtures/mutation.json');
    const content = fs.readFileSync(fixturePath, 'utf-8');
    const mutants = parseReport(content);

    expect(mutants.length).toBe(6);

    const gaps = findGaps(mutants);
    expect(gaps.length).toBe(2);
  });

  it('parses exact originalCode for gaps from fixture', () => {
    const fixturePath = path.resolve('test/fixtures/mutation.json');
    const content = fs.readFileSync(fixturePath, 'utf-8');
    const mutants = parseReport(content);
    const gaps = findGaps(mutants);

    const logicalGap = gaps.find((g) => g.mutatorName === 'LogicalOperator');
    expect(logicalGap).toBeDefined();
    expect(logicalGap?.originalCode).toBe('!!protocol && PROTOCOL_SCRIPT_RE.test(protocol)');
    expect(logicalGap?.status).toBe('Survived');
  });

  it('parses code spanning several lines correctly', () => {
    const report = {
      files: {
        'src/multi.ts': {
          source: 'const fn = () => {\n  return 42;\n};',
          mutants: [
            {
              id: '1',
              mutatorName: 'BlockStatement',
              replacement: '{}',
              status: 'Survived',
              location: {
                start: { line: 1, column: 18 },
                end: { line: 3, column: 2 },
              },
            },
          ],
        },
      },
    };
    const mutants = parseReport(report);
    expect(mutants[0].originalCode).toBe('{\n  return 42;\n}');
  });

  it('throws a clear error on malformed JSON report', () => {
    expect(() => parseReport('not valid json')).toThrow();
    expect(() => parseReport(JSON.stringify({}))).toThrow();
  });

  it('rejects empty targets list in runBreaker', async () => {
    await expect(runBreaker('/tmp', [])).rejects.toThrow(/empty/i);
  });

  it('gives clear error for missing StrykerJS', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    try {
      await expect(
        runBreaker(tmpDir, [{ file: 'src/foo.ts' }])
      ).rejects.toThrow(/StrykerJS not found/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('passes exact --mutate value for a range and for startLine only', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    const reportsDir = path.join(tmpDir, 'reports');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });

    const argsLogPath = path.join(tmpDir, 'args.json');
    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(argsLogPath)}, JSON.stringify(process.argv.slice(2)));
const reportsDir = require('node:path').join(process.cwd(), 'reports');
require('node:fs').mkdirSync(reportsDir, { recursive: true });
require('node:fs').writeFileSync(require('node:path').join(reportsDir, 'mutation.json'), JSON.stringify({ files: {} }));
process.exit(0);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    try {
      await runBreaker(tmpDir, [
        { file: 'src/a.ts', startLine: 10, endLine: 20 },
        { file: 'src/b.ts', startLine: 5 },
      ]);
      const loggedArgs = JSON.parse(fs.readFileSync(argsLogPath, 'utf-8'));
      const mutateIndex = loggedArgs.indexOf('--mutate');
      expect(mutateIndex).not.toBe(-1);
      expect(loggedArgs[mutateIndex + 1]).toBe('src/a.ts:10-20,src/b.ts:5-5');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports relative repo path', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    const reportsDir = path.join(tmpDir, 'reports');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });

    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
const reportsDir = require('node:path').join(process.cwd(), 'reports');
require('node:fs').mkdirSync(reportsDir, { recursive: true });
require('node:fs').writeFileSync(require('node:path').join(reportsDir, 'mutation.json'), JSON.stringify({ files: {} }));
process.exit(0);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    try {
      const relPath = path.relative(process.cwd(), tmpDir) || '.';
      const mutants = await runBreaker(relPath, [{ file: 'src/a.ts' }]);
      expect(Array.isArray(mutants)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('ensures secrets are not passed to the child process', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    const reportsDir = path.join(tmpDir, 'reports');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });

    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
if (process.env.GITHUB_TOKEN !== undefined) {
  process.exit(1);
}
const reportsDir = require('node:path').join(process.cwd(), 'reports');
require('node:fs').mkdirSync(reportsDir, { recursive: true });
require('node:fs').writeFileSync(require('node:path').join(reportsDir, 'mutation.json'), JSON.stringify({ files: {} }));
process.exit(0);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    const originalToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'secret-token-123';
    try {
      const mutants = await runBreaker(tmpDir, [{ file: 'src/a.ts' }]);
      expect(Array.isArray(mutants)).toBe(true);
    } finally {
      if (originalToken !== undefined) {
        process.env.GITHUB_TOKEN = originalToken;
      } else {
        delete process.env.GITHUB_TOKEN;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles missing report file after stryker completion', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });

    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
process.exit(0);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    try {
      await expect(
        runBreaker(tmpDir, [{ file: 'src/a.ts' }])
      ).rejects.toThrow(/mutation report not found/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('handles timeout correctly', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });

    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
setTimeout(() => {}, 5000);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    try {
      await expect(
        runBreaker(tmpDir, [{ file: 'src/a.ts' }], { timeoutMs: 200 })
      ).rejects.toThrow(/timed out/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('failed run does not return an old report', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const binDir = path.join(tmpDir, 'node_modules', '.bin');
    const reportsDir = path.join(tmpDir, 'reports');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(reportsDir, { recursive: true });

    const oldReportPath = path.join(reportsDir, 'mutation.json');
    fs.writeFileSync(oldReportPath, JSON.stringify({ old: true }));

    const fakeStrykerPath = path.join(binDir, 'stryker');
    const fakeStrykerScript = `#!/usr/bin/env node
process.exit(1);
`;
    fs.writeFileSync(fakeStrykerPath, fakeStrykerScript, { mode: 0o755 });

    try {
      await expect(
        runBreaker(tmpDir, [{ file: 'src/a.ts' }])
      ).rejects.toThrow(/Stryker execution failed/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parseReport throws if a position is outside the source', () => {
    const report = {
      files: {
        'src/foo.ts': {
          source: 'const a = 1;',
          mutants: [
            {
              id: '1',
              mutatorName: 'BinaryOperator',
              replacement: '-',
              status: 'Survived',
              location: {
                start: { line: 99, column: 1 },
                end: { line: 99, column: 5 },
              },
            },
          ],
        },
      },
    };
    expect(() => parseReport(report)).toThrow();
  });
});
