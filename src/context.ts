import fs from 'node:fs';
import path from 'node:path';
import type { Gap } from './types.ts';

export function readGapContext(repoPath: string, gap: Gap, contextLines = 15): string {
  const filePath = path.join(repoPath, gap.file);
  if (!fs.existsSync(filePath)) {
    throw new Error(`File not found: ${gap.file} at line ${gap.start.line}`);
  }
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);
  const targetLine = gap.start.line;
  if (targetLine < 1 || targetLine > lines.length) {
    throw new Error(`Line ${targetLine} is outside file ${gap.file} (total lines: ${lines.length})`);
  }
  const half = Math.floor(contextLines / 2);
  const startLine = Math.max(1, targetLine - half);
  const endLine = Math.min(lines.length, targetLine + half);

  const snippetLines: string[] = [];
  for (let i = startLine; i <= endLine; i++) {
    const prefix = i === targetLine ? '>> ' : '   ';
    snippetLines.push(`${i}${prefix}${lines[i - 1]}`);
  }
  return snippetLines.join('\n');
}
