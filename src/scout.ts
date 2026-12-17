import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { runBreaker, findGaps } from './breaker.ts';
import type { Target, RunOptions, Mutant } from './breaker.ts';
import type { Gap, Case } from './types.ts';
import { loadConfig } from './config.ts';

const execFileAsync = promisify(execFile);

export interface BuildQueueOptions {
  breaker?: (repoPath: string, targets: Target[], options?: RunOptions) => Promise<Mutant[]>;
}

export interface LoadOrBuildQueueOptions extends BuildQueueOptions {
  stateFolder?: string;
}

async function getBlameMap(repoPath: string, file: string): Promise<Map<number, { commit: string; commitTitle: string; committerTime: number }>> {
  const map = new Map<number, { commit: string; commitTitle: string; committerTime: number }>();
  let stdout: string;
  try {
    const res = await execFileAsync('git', ['blame', '--line-porcelain', file], {
      cwd: repoPath,
      maxBuffer: 10 * 1024 * 1024,
    });
    stdout = res.stdout;
  } catch (err) {
    throw new Error(`Failed to run git blame for ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }

  const lines = stdout.split('\n');
  let currentCommit = '';
  let currentTitle = '';
  let currentCommitterTime = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(/^([0-9a-f]{40})\s+(\d+)\s+(\d+)/);
    if (match) {
      currentCommit = match[1];
      i++;
      while (i < lines.length && !lines[i].startsWith('\t')) {
        const l = lines[i];
        if (l.startsWith('summary ')) {
          currentTitle = l.substring(8);
        } else if (l.startsWith('committer-time ')) {
          currentCommitterTime = Number(l.substring(15));
        }
        i++;
      }
      const finalLineNum = Number(match[3]);
      map.set(finalLineNum, {
        commit: currentCommit,
        commitTitle: currentTitle,
        committerTime: currentCommitterTime,
      });
    }
  }
  return map;
}

export async function buildQueue(
  repoPathRaw: string,
  maxGapsPerCase: number,
  options: BuildQueueOptions = {}
): Promise<Case[]> {
  const repoPath = path.resolve(repoPathRaw);

  // 1. Require clean git working tree and HEAD equal to main
  const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain'], { cwd: repoPath });
  if (statusOut.trim() !== '') {
    throw new Error('Working tree is not clean');
  }

  const { stdout: branchOut } = await execFileAsync('git', ['branch', '--show-current'], { cwd: repoPath });
  const branch = branchOut.trim();
  if (branch !== 'main') {
    throw new Error(`HEAD is not main (current branch: ${branch})`);
  }

  // 2. Run breaker on src/**/*.ts with 20-minute timeout
  const breakerFn = options.breaker ?? runBreaker;
  const timeoutMs = 20 * 60 * 1000;
  const mutants = await breakerFn(repoPath, [{ file: 'src/**/*.ts' }], { timeoutMs });
  if (!mutants || mutants.length === 0) {
    throw new Error('Breaker returned zero mutants');
  }

  const gaps = findGaps(mutants);
  if (gaps.length === 0) {
    return [];
  }

  // 3. Run git blame once per file
  const uniqueFiles = Array.from(new Set(gaps.map((g) => g.file)));
  const blameMaps = new Map<string, Map<number, { commit: string; commitTitle: string; committerTime: number }>>();
  for (const file of uniqueFiles) {
    const map = await getBlameMap(repoPath, file);
    blameMaps.set(file, map);
  }

  // Attach commit info to gaps
  interface GapWithCommit extends Gap {
    commit: string;
    commitTitle: string;
    committerTime: number;
  }

  const gapsWithCommit: GapWithCommit[] = gaps.map((g) => {
    const fileMap = blameMaps.get(g.file);
    const info = fileMap?.get(g.start.line);
    if (!info) {
      throw new Error(`No blame entry found for file ${g.file} line ${g.start.line}`);
    }
    return {
      ...g,
      commit: info.commit,
      commitTitle: info.commitTitle,
      committerTime: info.committerTime,
    };
  });

  // Sort gaps by file, line, column, mutatorName, replacement using plain < and > comparison
  gapsWithCommit.sort((a, b) => {
    if (a.file < b.file) return -1;
    if (a.file > b.file) return 1;
    if (a.start.line !== b.start.line) return a.start.line - b.start.line;
    if (a.start.column !== b.start.column) return a.start.column - b.start.column;
    if (a.mutatorName < b.mutatorName) return -1;
    if (a.mutatorName > b.mutatorName) return 1;
    if (a.replacement < b.replacement) return -1;
    if (a.replacement > b.replacement) return 1;
    return 0;
  });

  // Group by commit
  const commitMap = new Map<string, { commit: string; commitTitle: string; committerTime: number; gaps: GapWithCommit[] }>();
  for (const g of gapsWithCommit) {
    let group = commitMap.get(g.commit);
    if (!group) {
      group = {
        commit: g.commit,
        commitTitle: g.commitTitle,
        committerTime: g.committerTime,
        gaps: [],
      };
      commitMap.set(g.commit, group);
    }
    group.gaps.push(g);
  }

  // Sort commits: newest first (committerTime desc, then commit hash asc using < and >)
  const sortedCommits = Array.from(commitMap.values()).sort((a, b) => {
    if (b.committerTime !== a.committerTime) {
      return b.committerTime - a.committerTime;
    }
    if (a.commit < b.commit) return -1;
    if (a.commit > b.commit) return 1;
    return 0;
  });

  // Build cases per commit and number them before reordering
  const commitCasesList: Case[][] = [];

  for (const commitGroup of sortedCommits) {
    const commitGaps = commitGroup.gaps;
    const commitHash8 = commitGroup.commit.substring(0, 8);
    const commitDate = new Date(commitGroup.committerTime * 1000).toISOString();
    const casesForCommit: Case[] = [];

    for (let i = 0; i < commitGaps.length; i += maxGapsPerCase) {
      const chunk = commitGaps.slice(i, i + maxGapsPerCase);
      const caseIndex = Math.floor(i / maxGapsPerCase) + 1;
      casesForCommit.push({
        id: `${commitHash8}-${caseIndex}`,
        commit: commitGroup.commit,
        commitTitle: commitGroup.commitTitle,
        commitDate,
        gaps: chunk.map(({ commit, commitTitle, committerTime, ...rest }) => rest),
      });
    }
    commitCasesList.push(casesForCommit);
  }

  // Put the first case of every commit first, then the leftovers
  const firstCases: Case[] = [];
  const leftoverCases: Case[] = [];

  for (const casesForCommit of commitCasesList) {
    if (casesForCommit.length > 0) {
      firstCases.push(casesForCommit[0]);
      for (let i = 1; i < casesForCommit.length; i++) {
        leftoverCases.push(casesForCommit[i]);
      }
    }
  }

  return [...firstCases, ...leftoverCases];
}

export async function loadOrBuildQueue(
  repoPathRaw: string,
  maxGapsPerCase: number,
  options: LoadOrBuildQueueOptions = {}
): Promise<Case[]> {
  const repoPath = path.resolve(repoPathRaw);
  const stateFolder = options.stateFolder ?? 'state';
  const queueJsonPath = path.join(stateFolder, 'queue.json');
  const queueTmpPath = path.join(stateFolder, 'queue.json.tmp');

  if (fs.existsSync(queueJsonPath)) {
    let rawContent: string;
    try {
      rawContent = fs.readFileSync(queueJsonPath, 'utf-8');
    } catch (err) {
      throw new Error(`Failed to read queue.json. Please delete the file.`);
    }

    let parsed: any;
    try {
      parsed = JSON.parse(rawContent);
    } catch (err) {
      throw new Error(`queue.json contains invalid JSON. Please delete the file.`);
    }

    if (!parsed || typeof parsed !== 'object') {
      throw new Error(`queue.json is invalid. Please delete the file.`);
    }

    if (parsed.maxGapsPerCase !== maxGapsPerCase) {
      throw new Error(`maxGapsPerCase in queue.json differs (${parsed.maxGapsPerCase} vs ${maxGapsPerCase}). Please delete the file.`);
    }

    if (!Array.isArray(parsed.cases)) {
      throw new Error(`queue.json cases is not an array. Please delete the file.`);
    }

    const { stdout: baseCommitOut } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repoPath });
    const currentBaseCommit = baseCommitOut.trim();

    if (parsed.baseCommit !== currentBaseCommit) {
      throw new Error(`baseCommit in queue.json differs from current main. Please delete the file.`);
    }

    return parsed.cases;
  }

  const { stdout: baseCommitOut } = await execFileAsync('git', ['rev-parse', 'main'], { cwd: repoPath });
  const currentBaseCommit = baseCommitOut.trim();

  const cases = await buildQueue(repoPath, maxGapsPerCase, options);
  const data = {
    baseCommit: currentBaseCommit,
    maxGapsPerCase,
    cases,
  };

  fs.mkdirSync(stateFolder, { recursive: true });
  fs.writeFileSync(queueTmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(queueTmpPath, queueJsonPath);

  return cases;
}

const isMain = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isMain) {
  (async () => {
    try {
      const config = loadConfig();
      const stateFolder = 'state';
      const queueJsonPath = path.join(stateFolder, 'queue.json');
      const existed = fs.existsSync(queueJsonPath);

      const cases = await loadOrBuildQueue(config.targetRepoPath, config.maxGapsPerCase, { stateFolder });
      const totalGaps = cases.reduce((sum, c) => sum + c.gaps.length, 0);
      const uniqueCommits = new Set(cases.map((c) => c.commit)).size;
      const totalCases = cases.length;
      const status = existed ? 'reused' : 'built';

      console.log(`Queue ${status}:`);
      console.log(`  Gaps: ${totalGaps}`);
      console.log(`  Commits: ${uniqueCommits}`);
      console.log(`  Cases: ${totalCases}`);
    } catch (err) {
      console.error('Error:', err instanceof Error ? err.message : String(err));
      process.exit(1);
    }
  })();
}
