import { runAgent } from '@future-agi/omega-core';
import type { Gap } from './types.ts';
import { readGapContext } from './context.ts';

export interface AgentDefinition {
  id: string;
  name: string;
  instructions: string;
  model: string;
  tools: any[];
}

export const analystInstructions = 'Reply with JSON only matching {"keep":[{"gap":n,"risk":"high"|"medium"|"low","input":"...","originalResult":"...","changedResult":"...","why":"..."}],"drop":[{"gap":n,"reason":"..."}]}. Drop a gap only if the change cannot alter any result through the public functions. Work out the result of the original code and of the changed code for your input; they must differ, otherwise pick another input. Code comments are examples, not proof.';

export const reviewerInstructions = 'Reply with JSON only matching {"decision":"retry"|"needs_human","reason":"..."}.';

export const reporterInstructions = 'Reply with JSON only matching {"summary":"...","highlights":["..."]}. It must not add numbers that are not in the input.';

export const analyst: AgentDefinition = {
  id: 'analyst',
  name: 'Analyst',
  instructions: analystInstructions,
  model: process.env.AGENT_MODEL ?? '',
  tools: []
};

export const reviewer: AgentDefinition = {
  id: 'reviewer',
  name: 'Reviewer',
  instructions: reviewerInstructions,
  model: process.env.AGENT_MODEL ?? '',
  tools: []
};

export const reporter: AgentDefinition = {
  id: 'reporter',
  name: 'Reporter',
  instructions: reporterInstructions,
  model: process.env.AGENT_MODEL ?? '',
  tools: []
};

export interface AnalystKeepItem {
  gap: number;
  risk: 'high' | 'medium' | 'low';
  input: string;
  originalResult: string;
  changedResult: string;
  why: string;
}

export interface AnalystDropItem {
  gap: number;
  reason: string;
}

export interface AnalystResult {
  keep: AnalystKeepItem[];
  drop: AnalystDropItem[];
}

export interface ReviewerResult {
  decision: 'retry' | 'needs_human';
  reason: string;
}

export interface ReporterResult {
  summary: string;
  highlights: string[];
}

export function cleanJsonText(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('```json')) {
    text = text.substring(7);
  } else if (text.startsWith('```')) {
    text = text.substring(3);
  }
  if (text.endsWith('```')) {
    text = text.substring(0, text.length - 3);
  }
  return text.trim();
}

// Analyst
export function buildAnalystInput(repoPath: string, gaps: Gap[]): string {
  const details = gaps.map((gap, idx) => {
    const codeCtx = readGapContext(repoPath, gap, 15);
    return `Gap index ${idx}:\nFile: ${gap.file}, Line: ${gap.start.line}\nMutator: ${gap.mutatorName}, Original: ${gap.originalCode}, Replacement: ${gap.replacement}\nCode context:\n${codeCtx}`;
  }).join('\n\n');

  return `Case Gaps:\n${details}`;
}

export function validateAnalystReply(raw: string, totalGaps: number): { value?: AnalystResult; error?: string } {
  try {
    const cleaned = cleanJsonText(raw);
    const parsed = JSON.parse(cleaned) as any;
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'Output is not a JSON object' };
    }
    if (!Array.isArray(parsed.keep) || !Array.isArray(parsed.drop)) {
      return { error: 'Missing keep or drop arrays' };
    }

    const seen = new Set<number>();
    const keep: AnalystKeepItem[] = [];
    const drop: AnalystDropItem[] = [];

    for (const item of parsed.keep) {
      if (typeof item.gap !== 'number' || item.gap < 0 || item.gap >= totalGaps) {
        return { error: `Invalid gap index in keep: ${item.gap}` };
      }
      if (seen.has(item.gap)) {
        return { error: `Duplicated gap index: ${item.gap}` };
      }
      seen.add(item.gap);
      if (!['high', 'medium', 'low'].includes(item.risk)) {
        return { error: `Invalid risk level: ${item.risk}` };
      }
      if (typeof item.input !== 'string' || item.input.trim() === '') {
        return { error: 'Missing input for gap' };
      }
      if (typeof item.originalResult !== 'string' || item.originalResult.trim() === '') {
        return { error: 'Missing originalResult for gap' };
      }
      if (typeof item.changedResult !== 'string' || item.changedResult.trim() === '') {
        return { error: 'Missing changedResult for gap' };
      }
      if (item.originalResult === item.changedResult) {
        return { error: `Original result equals changedResult for gap ${item.gap}` };
      }
      if (typeof item.why !== 'string' || item.why.trim() === '') {
        return { error: 'Missing why for gap' };
      }
      keep.push({
        gap: item.gap,
        risk: item.risk,
        input: item.input,
        originalResult: item.originalResult,
        changedResult: item.changedResult,
        why: item.why
      });
    }

    for (const item of parsed.drop) {
      if (typeof item.gap !== 'number' || item.gap < 0 || item.gap >= totalGaps) {
        return { error: `Invalid gap index in drop: ${item.gap}` };
      }
      if (seen.has(item.gap)) {
        return { error: `Duplicated gap index: ${item.gap}` };
      }
      seen.add(item.gap);
      if (typeof item.reason !== 'string' || item.reason.trim() === '') {
        return { error: 'Missing reason for dropped gap' };
      }
      drop.push({ gap: item.gap, reason: item.reason });
    }

    if (seen.size !== totalGaps) {
      return { error: `Expected ${totalGaps} unique gaps across keep and drop, got ${seen.size}` };
    }

    return { value: { keep, drop } };
  } catch (err) {
    return { error: `JSON parse error: ${String(err)}` };
  }
}

// Reviewer
export function buildReviewerInput(judgeResultJson: string, sonarResultJson: string): string {
  return `Judge Result:\n${judgeResultJson}\n\nSonarQube Result:\n${sonarResultJson}`;
}

export function validateReviewerReply(raw: string): { value?: ReviewerResult; error?: string } {
  try {
    const cleaned = cleanJsonText(raw);
    const parsed = JSON.parse(cleaned) as any;
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'Output is not a JSON object' };
    }
    if (!['retry', 'needs_human'].includes(parsed.decision)) {
      return { error: `Invalid decision: ${parsed.decision}` };
    }
    if (typeof parsed.reason !== 'string' || parsed.reason.trim() === '') {
      return { error: 'Missing or empty reason' };
    }
    return { value: { decision: parsed.decision, reason: parsed.reason } };
  } catch (err) {
    return { error: `JSON parse error: ${String(err)}` };
  }
}

// Reporter
export function extractNumbers(text: string): number[] {
  const regex = /-?\d+(\.\d+)?/g;
  const results: number[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const numStr = match[0];
    const startIndex = match.index;
    const endIndex = regex.lastIndex;

    let hasLetterLeft = false;
    let i = startIndex - 1;
    while (i >= 0) {
      const char = text[i];
      if (/[a-zA-Z]/.test(char)) {
        hasLetterLeft = true;
        break;
      }
      if (/\s/.test(char) || /[.,;:!?"'()\[\]{}]/.test(char)) {
        break;
      }
      i--;
    }

    let hasLetterRight = false;
    let j = endIndex;
    while (j < text.length) {
      const char = text[j];
      if (/[a-zA-Z]/.test(char)) {
        hasLetterRight = true;
        break;
      }
      if (/\s/.test(char) || /[.,;:!?"'()\[\]{}]/.test(char)) {
        break;
      }
      j++;
    }

    if (!hasLetterLeft && !hasLetterRight) {
      results.push(Number(numStr));
    }
  }

  return results;
}

export function buildReporterInput(summaryJson: string): string {
  return `Input Numbers & Summary:\n${summaryJson}`;
}

export function validateReporterReply(raw: string, inputData: string): { value?: ReporterResult; error?: string } {
  try {
    const cleaned = cleanJsonText(raw);
    const parsed = JSON.parse(cleaned) as any;
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'Output is not a JSON object' };
    }
    if (typeof parsed.summary !== 'string' || parsed.summary.trim() === '') {
      return { error: 'Missing or empty summary' };
    }
    if (!Array.isArray(parsed.highlights) || parsed.highlights.some((h: any) => typeof h !== 'string')) {
      return { error: 'Highlights must be an array of strings' };
    }

    const inputNums = new Set(extractNumbers(inputData));
    const outputText = parsed.summary + ' ' + parsed.highlights.join(' ');
    const outputNums = extractNumbers(outputText);

    for (const num of outputNums) {
      if (!inputNums.has(num)) {
        return { error: `Reporter introduced unauthorized number not present in input: ${num}` };
      }
    }

    return { value: { summary: parsed.summary, highlights: parsed.highlights } };
  } catch (err) {
    return { error: `JSON parse error: ${String(err)}` };
  }
}

// Agent Runner (askAgent)
export interface AskAgentOptions {
  model?: string;
  providers?: any[];
  validator: (raw: string) => { value?: any; error?: string };
}

export async function askAgent(
  agent: AgentDefinition,
  input: string,
  options: AskAgentOptions
): Promise<{ ok: boolean; value?: any; error?: string }> {
  const agentSpec = {
    name: agent.name,
    instructions: agent.instructions,
    model: options.model ?? agent.model,
    tools: agent.tools
  };

  let currentInput = input;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const output = await runAgent(agentSpec, currentInput, {
        providers: options.providers
      });
      const textContent = typeof output.content === 'string'
        ? output.content
        : JSON.stringify(output.content);

      const validation = options.validator(textContent);
      if (validation.value !== undefined) {
        return { ok: true, value: validation.value };
      }

      if (attempt === 1) {
        currentInput = `${input}\n\n[Previous attempt failed validation: ${validation.error}. Please correct your output and reply with valid JSON only.]`;
      } else {
        return { ok: false, error: validation.error };
      }
    } catch (err) {
      if (attempt === 2) {
        return { ok: false, error: String(err) };
      }
      currentInput = `${input}\n\n[Previous attempt threw error: ${String(err)}. Please correct your output.]`;
    }
  }
  return { ok: false, error: 'Max attempts reached' };
}
