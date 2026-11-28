import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

export function loadFixtures() {
  const expected = read('fixtures/expected.json');
  const loader = fileURLToPath(new URL('tools/read_fixtures.py', root));
  const messages = JSON.parse(execFileSync('python3', [loader], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
  if (Object.keys(messages).sort().join('\n') !== Object.keys(expected).sort().join('\n')) {
    throw new Error('Each fixture must have an expected result and each expected result must have a fixture.');
  }
  return Object.entries(expected).map(([name, want]) => ({ name, want, message: messages[name] }));
}

export const bankRules = [...read('rules/mandiri.json'), ...read('rules/jenius.json')];
export const classifierRules = read('rules/keywords.json');
export const testContext = { owner_names: ['ANDI WIJAYA'] };
