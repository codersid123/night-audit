import { describe, it, expect } from 'vitest';
import { functionModel } from '@future-agi/omega-core/testing';
import {
  cleanJsonText,
  validateAnalystReply,
  validateReviewerReply,
  validateReporterReply,
  askAgent,
  reviewer,
  extractNumbers
} from '../src/agents.ts';

describe('agents & validators', () => {
  it('cleans json fences correctly', () => {
    expect(cleanJsonText('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(cleanJsonText('```\n{"a":1}\n```')).toBe('{"a":1}');
    expect(cleanJsonText('  {"a":1}  ')).toBe('{"a":1}');
  });

  it('validates analyst reply correctly', () => {
    const valid = JSON.stringify({
      keep: [{ gap: 0, risk: 'high', input: 'x', originalResult: '1', changedResult: '2', why: 'diff' }],
      drop: [{ gap: 1, reason: 'Unreachable' }]
    });
    const res = validateAnalystReply(valid, 2);
    expect(res.error).toBeUndefined();
    expect(res.value?.keep.length).toBe(1);
    expect(res.value?.drop.length).toBe(1);

    // Invalid JSON
    expect(validateAnalystReply('not json', 2).error).toBeDefined();

    // Missing gap (only index 0, but total is 2)
    const missing = JSON.stringify({
      keep: [{ gap: 0, risk: 'high', input: 'x', originalResult: '1', changedResult: '2', why: 'diff' }],
      drop: []
    });
    expect(validateAnalystReply(missing, 2).error).toContain('Expected 2 unique gaps');

    // Duplicated gap
    const dup = JSON.stringify({
      keep: [
        { gap: 0, risk: 'high', input: 'x', originalResult: '1', changedResult: '2', why: 'diff' },
        { gap: 0, risk: 'low', input: 'x', originalResult: '1', changedResult: '2', why: 'diff' }
      ],
      drop: []
    });
    expect(validateAnalystReply(dup, 1).error).toContain('Duplicated gap index');

    // Bad index
    const badIdx = JSON.stringify({
      keep: [{ gap: 5, risk: 'high', input: 'x', originalResult: '1', changedResult: '2', why: 'diff' }],
      drop: []
    });
    expect(validateAnalystReply(badIdx, 2).error).toContain('Invalid gap index');

    // originalResult equals changedResult
    const sameRes = JSON.stringify({
      keep: [{ gap: 0, risk: 'high', input: 'x', originalResult: '1', changedResult: '1', why: 'same' }],
      drop: []
    });
    expect(validateAnalystReply(sameRes, 1).error).toContain('Original result equals changedResult');
  });

  it('validates reviewer reply correctly', () => {
    const valid = JSON.stringify({ decision: 'retry', reason: 'Flaky test' });
    const res = validateReviewerReply(valid);
    expect(res.error).toBeUndefined();
    expect(res.value?.decision).toBe('retry');

    expect(validateReviewerReply('{"decision":"unknown","reason":"x"}').error).toBeDefined();
    expect(validateReviewerReply('{"decision":"retry","reason":""}').error).toBeDefined();
  });

  it('validates reporter reply and checks number constraints', () => {
    const inputData = 'Passed: 5, Failed: 0, case-17, 5cd9e676';
    const valid = JSON.stringify({ summary: 'Tests passed 5 times and 0 failed', highlights: ['Score: 5'] });
    const res = validateReporterReply(valid, inputData);
    expect(res.error).toBeUndefined();

    // Unauthorized number 99
    const invalidNum = JSON.stringify({ summary: 'Tests passed 99 times', highlights: [] });
    const resInv = validateReporterReply(invalidNum, inputData);
    expect(resInv.error).toContain('unauthorized number');
  });

  it('extractNumbers ignores digits inside words like case-17 or 5cd9e676', () => {
    const text = 'case-17 and 5cd9e676 and item-3 but 42 and -5';
    const nums = extractNumbers(text);
    expect(nums).toEqual([42, -5]);
  });

  it('askAgent succeeds on valid response', async () => {
    const model = functionModel({
      respond: async () => JSON.stringify({ decision: 'needs_human', reason: 'Hard' })
    });
    const result = await askAgent(
      reviewer,
      'Input',
      {
        model: model.id,
        providers: [model],
        validator: validateReviewerReply
      }
    );
    expect(result.ok).toBe(true);
    expect(result.value?.decision).toBe('needs_human');
  });

  it('askAgent succeeds on retry when first attempt fails validation', async () => {
    let attempt = 0;
    const model = functionModel({
      respond: async () => {
        attempt++;
        if (attempt === 1) {
          return 'bad json response';
        }
        return JSON.stringify({ decision: 'retry', reason: 'Fixed on retry' });
      }
    });

    const result = await askAgent(
      reviewer,
      'Input',
      {
        model: model.id,
        providers: [model],
        validator: validateReviewerReply
      }
    );
    expect(result.ok).toBe(true);
    expect(result.value?.decision).toBe('retry');
    expect(attempt).toBe(2);
  });

  it('askAgent fails when both attempts fail', async () => {
    const model = functionModel({
      respond: async () => 'still bad'
    });
    const result = await askAgent(
      reviewer,
      'Input',
      {
        model: model.id,
        providers: [model],
        validator: validateReviewerReply
      }
    );
    expect(result.ok).toBe(false);
    expect(result.error).toBeDefined();
  });
});
