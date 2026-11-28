import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../rules/', import.meta.url);
const indexPath = new URL('index.json', root);
export const readIndex = () => JSON.parse(readFileSync(indexPath, 'utf8'));

export function indexWithHashes(index) {
  return {
    version: index.version,
    files: index.files.map(({ file }) => ({
      file,
      sha256: createHash('sha256').update(readFileSync(new URL(file, root))).digest('hex'),
    })),
  };
}

if (process.argv.includes('--write')) {
  writeFileSync(indexPath, JSON.stringify(indexWithHashes(readIndex()), null, 2) + '\n');
}
