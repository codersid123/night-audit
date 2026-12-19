import type { JudgeResult } from './types.ts';

export function judgeFeedback(result: JudgeResult): string[] {
  const lines: string[] = [];

  for (const check of result.checks) {
    if (!check.passed) {
      lines.push(check.reason);
    }
  }

  if (result.gaps) {
    for (const gap of result.gaps) {
      if (gap.status !== 'Killed') {
        lines.push(
          `File: ${gap.file}, Line: ${gap.start.line}, OriginalCode: ${gap.originalCode}, Replacement: ${gap.replacement}, Status: ${gap.status}`
        );
      }
    }
  }

  return lines;
}
