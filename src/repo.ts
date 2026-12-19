import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const defaultWorkRoot = path.resolve(projectRoot, '../night-audit-work');

export async function prepareRepo(repoPath: string, caseId: string, options?: { workRoot?: string }): Promise<void> {
  const workRoot = path.resolve(options?.workRoot ?? defaultWorkRoot);
  const resolvedRepoPath = path.resolve(repoPath);
  const rel = path.relative(workRoot, resolvedRepoPath);

  if (rel === '' || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Repo path ${repoPath} must be strictly inside night-audit-work directory (${workRoot})`);
  }

  if (!fs.existsSync(resolvedRepoPath) || !fs.existsSync(path.join(resolvedRepoPath, '.git'))) {
    throw new Error(`Repo path ${repoPath} is not a valid git repository`);
  }

  await execFileAsync('git', ['switch', '-C', `night-audit/${caseId}`, 'main'], { cwd: resolvedRepoPath });
  await execFileAsync('git', ['reset', '--hard', 'main'], { cwd: resolvedRepoPath });
  await execFileAsync('git', ['clean', '-fd'], { cwd: resolvedRepoPath });
}

export async function resetRepo(repoPath: string, options?: { workRoot?: string }): Promise<void> {
  const workRoot = path.resolve(options?.workRoot ?? defaultWorkRoot);
  const resolvedRepoPath = path.resolve(repoPath);
  const rel = path.relative(workRoot, resolvedRepoPath);

  if (rel === '' || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Repo path ${repoPath} must be strictly inside night-audit-work directory (${workRoot})`);
  }

  if (!fs.existsSync(resolvedRepoPath) || !fs.existsSync(path.join(resolvedRepoPath, '.git'))) {
    throw new Error(`Repo path ${repoPath} is not a valid git repository`);
  }

  await execFileAsync('git', ['reset', '--hard', 'main'], { cwd: resolvedRepoPath });
  await execFileAsync('git', ['clean', '-fd'], { cwd: resolvedRepoPath });
}
