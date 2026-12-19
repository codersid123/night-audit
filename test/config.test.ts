import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, getSecret, requireSetting, SECRET_NAMES } from '../src/config.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultTargetRepoPath = path.resolve(projectRoot, '../night-audit-work/ufo');

describe('config', () => {
  it('loads default values when env is empty', () => {
    const config = loadConfig({});
    expect(config.targetRepoPath).toBe(defaultTargetRepoPath);
    expect(config.maxGapsPerCase).toBe(5);
    expect(config.maxCostUsd).toBe(5);
    expect(config.maxCases).toBeUndefined();
  });

  it('treats blank or whitespace-only settings as unset', () => {
    const config = loadConfig({
      TARGET_REPO_PATH: '   ',
      GITHUB_REPO: '',
      MAX_CASES: '   ',
    });
    expect(config.targetRepoPath).toBe(defaultTargetRepoPath);
    expect(config.githubRepo).toBe('');
    expect(config.maxCases).toBeUndefined();
  });

  it('loads provided values correctly', () => {
    const config = loadConfig({
      TARGET_REPO_PATH: '../night-audit-work/custom',
      GITHUB_REPO: 'org/repo',
      SONAR_PROJECT_KEY: 'proj1',
      AGENT_MODEL: 'model-a',
      TIRION_MODEL: 'model-t',
      MAX_CASES: '10',
      MAX_GAPS_PER_CASE: '3',
      MAX_COST_USD: '12.5',
    });
    expect(config.targetRepoPath).toBe(path.resolve(projectRoot, '../night-audit-work/custom'));
    expect(config.githubRepo).toBe('org/repo');
    expect(config.sonarProjectKey).toBe('proj1');
    expect(config.agentModel).toBe('model-a');
    expect(config.tirionModel).toBe('model-t');
    expect(config.maxCases).toBe(10);
    expect(config.maxGapsPerCase).toBe(3);
    expect(config.maxCostUsd).toBe(12.5);
  });

  it('rejects invalid numbers for MAX_CASES and MAX_GAPS_PER_CASE (must be whole numbers >= 1)', () => {
    const config = loadConfig({ MAX_CASES: '1', MAX_GAPS_PER_CASE: '1' });
    expect(config.maxCases).toBe(1);
    expect(config.maxGapsPerCase).toBe(1);

    expect(() => loadConfig({ MAX_CASES: 'abc' })).toThrow(/MAX_CASES/);
    expect(() => loadConfig({ MAX_CASES: '0' })).toThrow(/MAX_CASES/);
    expect(() => loadConfig({ MAX_CASES: '-1' })).toThrow(/MAX_CASES/);
    expect(() => loadConfig({ MAX_CASES: '1.5' })).toThrow(/MAX_CASES/);
    expect(() => loadConfig({ MAX_GAPS_PER_CASE: '0' })).toThrow(/MAX_GAPS_PER_CASE/);
    expect(() => loadConfig({ MAX_GAPS_PER_CASE: '2.5' })).toThrow(/MAX_GAPS_PER_CASE/);
  });

  it('rejects invalid numbers for MAX_COST_USD (must be finite and > 0)', () => {
    expect(() => loadConfig({ MAX_COST_USD: 'not-a-number' })).toThrow(/MAX_COST_USD/);
    expect(() => loadConfig({ MAX_COST_USD: '0' })).toThrow(/MAX_COST_USD/);
    expect(() => loadConfig({ MAX_COST_USD: '-5' })).toThrow(/MAX_COST_USD/);
    expect(() => loadConfig({ MAX_COST_USD: 'Infinity' })).toThrow(/MAX_COST_USD/);
  });

  it('requires text settings using requireSetting', () => {
    const config = loadConfig({ GITHUB_REPO: '' });
    expect(() => requireSetting(config, 'githubRepo')).toThrow(/githubRepo/);

    const validConfig = loadConfig({ GITHUB_REPO: 'org/repo' });
    expect(() => requireSetting(validConfig, 'githubRepo')).not.toThrow();
    expect(requireSetting(validConfig, 'githubRepo')).toBe('org/repo');
  });

  it('exports SECRET_NAMES list', () => {
    expect(Array.isArray(SECRET_NAMES)).toBe(true);
    expect(SECRET_NAMES).toContain('GITHUB_TOKEN');
  });

  it('gets secret successfully when present', () => {
    const secret = getSecret('GITHUB_TOKEN', { GITHUB_TOKEN: 'secret-token-123' });
    expect(secret).toBe('secret-token-123');
  });

  it('throws error naming missing secret and never printing value', () => {
    expect(() => getSecret('GEMINI_API_KEY', {})).toThrow(/GEMINI_API_KEY/);
  });
});
