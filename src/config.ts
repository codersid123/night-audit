import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultTargetRepoPath = path.resolve(projectRoot, '../night-audit-work/ufo');

export const SECRET_NAMES = ['GITHUB_TOKEN', 'SONAR_TOKEN', 'GEMINI_API_KEY', 'DEEPSEEK_API_KEY'] as const;
export type SecretName = typeof SECRET_NAMES[number];

export interface Config {
  targetRepoPath: string;
  githubRepo: string;
  sonarProjectKey: string;
  agentModel: string;
  tirionModel: string;
  maxCases?: number;
  maxGapsPerCase: number;
  maxCostUsd: number;
}

function getEnvString(val: string | undefined): string | undefined {
  if (val === undefined) return undefined;
  const trimmed = val.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parseIntegerSetting(val: string | undefined, settingName: string, defaultValue: number): number;
function parseIntegerSetting(val: string | undefined, settingName: string): number | undefined;
function parseIntegerSetting(val: string | undefined, settingName: string, defaultValue?: number): number | undefined {
  const cleaned = getEnvString(val);
  if (cleaned === undefined) return defaultValue;
  const num = Number(cleaned);
  if (!Number.isInteger(num) || num < 1) {
    throw new Error(`Invalid number for setting ${settingName}: ${val}`);
  }
  return num;
}

function parseNumberSetting(val: string | undefined, settingName: string, defaultValue: number): number {
  const cleaned = getEnvString(val);
  if (cleaned === undefined) return defaultValue;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid number for setting ${settingName}: ${val}`);
  }
  return num;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  if (env === process.env) {
    if (fs.existsSync('.env')) {
      process.loadEnvFile();
    }
  }

  const rawTargetRepoPath = getEnvString(env.TARGET_REPO_PATH);
  const targetRepoPath = rawTargetRepoPath === undefined
    ? defaultTargetRepoPath
    : (path.isAbsolute(rawTargetRepoPath) ? rawTargetRepoPath : path.resolve(projectRoot, rawTargetRepoPath));

  const githubRepo = getEnvString(env.GITHUB_REPO) ?? '';
  const sonarProjectKey = getEnvString(env.SONAR_PROJECT_KEY) ?? '';
  const agentModel = getEnvString(env.AGENT_MODEL) ?? '';
  const tirionModel = getEnvString(env.TIRION_MODEL) ?? '';

  const maxCases = parseIntegerSetting(env.MAX_CASES, 'MAX_CASES');
  const maxGapsPerCase = parseIntegerSetting(env.MAX_GAPS_PER_CASE, 'MAX_GAPS_PER_CASE', 5);
  const maxCostUsd = parseNumberSetting(env.MAX_COST_USD, 'MAX_COST_USD', 5);

  return {
    targetRepoPath,
    githubRepo,
    sonarProjectKey,
    agentModel,
    tirionModel,
    maxCases,
    maxGapsPerCase,
    maxCostUsd,
  };
}

export function requireSetting(config: Config, key: keyof Config): string {
  const val = config[key];
  if (typeof val !== 'string' || val.trim() === '') {
    throw new Error(`Missing setting: ${String(key)}`);
  }
  return val;
}

export function getSecret(name: SecretName, env: Record<string, string | undefined> = process.env): string {
  const value = env[name];
  if (value === undefined || value === '') {
    throw new Error(`Missing secret: ${name}`);
  }
  return value;
}
