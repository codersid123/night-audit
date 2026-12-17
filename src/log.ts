import fs from 'node:fs';
import path from 'node:path';
import { SECRET_NAMES } from './config.ts';

export function log(
  runId: string,
  message: string,
  baseFolder: string = '.',
  env: Record<string, string | undefined> = process.env
): void {
  let processedMessage = message
    .replace(/\r\n/g, '\\n')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');

  for (const key of SECRET_NAMES) {
    const val = env[key];
    if (val !== undefined && val !== '') {
      processedMessage = processedMessage.split(val).join('[REDACTED]');
    }
  }

  const timestamp = new Date().toISOString();
  const line = `[${timestamp}] ${processedMessage}\n`;

  const runsDir = path.join(baseFolder, 'runs', runId);
  fs.mkdirSync(runsDir, { recursive: true });
  const logPath = path.join(runsDir, 'run.log');
  fs.appendFileSync(logPath, line, 'utf-8');
}
