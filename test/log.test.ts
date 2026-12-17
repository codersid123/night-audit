import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { log } from '../src/log.ts';

describe('log', () => {
  it('appends ISO-timestamped lines to runs/<runId>/run.log in base folder', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const runId = 'run-123';

    log(runId, 'Test message 1', tmpDir, {});
    log(runId, 'Test message 2', tmpDir, {});

    const logPath = path.join(tmpDir, 'runs', runId, 'run.log');
    expect(fs.existsSync(logPath)).toBe(true);

    const content = fs.readFileSync(logPath, 'utf-8');
    const lines = content.trim().split('\n');
    expect(lines.length).toBe(2);
    expect(lines[0]).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z\] Test message 1$/);
    expect(lines[1]).toMatch(/^\[\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z\] Test message 2$/);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('escapes line breaks in messages so each call writes exactly one line', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const runId = 'run-newlines';

    log(runId, 'Line one\nLine two\r\nLine three', tmpDir, {});

    const logPath = path.join(tmpDir, 'runs', runId, 'run.log');
    const content = fs.readFileSync(logPath, 'utf-8');
    const lines = content.trim().split('\n');
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toContain('\n');
    expect(lines[0]).not.toContain('\r');
    expect(lines[0]).toContain('Line one');
    expect(lines[0]).toContain('Line two');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('replaces known secret values with [REDACTED]', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-audit-test-'));
    const runId = 'run-sec';

    const env = {
      GITHUB_TOKEN: 'gh_secret_xyz',
      SONAR_TOKEN: 'sonar_abc',
      GEMINI_API_KEY: '', // empty should be skipped
      // DEEPSEEK_API_KEY is unset (undefined)
    };

    log(runId, 'Using token gh_secret_xyz and sonar sonar_abc and empty gemini ""', tmpDir, env);

    const logPath = path.join(tmpDir, 'runs', runId, 'run.log');
    const content = fs.readFileSync(logPath, 'utf-8');

    expect(content).toContain('[REDACTED]');
    expect(content).not.toContain('gh_secret_xyz');
    expect(content).not.toContain('sonar_abc');
    expect(content).toContain('""'); // empty was skipped for redaction

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
