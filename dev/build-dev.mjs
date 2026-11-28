import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bankRules, loadFixtures, testContext } from './fixtures.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'src');
const build = join(root, '.build-dev');
const privateOnly = ['dev/DevTools.js', ...['Phase0.js', 'Index.html', 'Strings.html', 'Styles.html']
  .map((file) => 'dev/phase0/' + file)];
const pushing = process.argv.includes('--push');
const read = (file) => JSON.parse(readFileSync(file, 'utf8'));

if (pushing) {
  const config = read(join(build, '.clasp.json'));
  if (!config.scriptId || !config.projectId ||
      [config.rootDir, config.srcDir].some((dir) => dir && dir !== '.' && dir !== './')) {
    throw new Error('Configure the private DEV project in .build-dev/.clasp.json first.');
  }
}

mkdirSync(build, { recursive: true });
const files = [];
for (const entry of readdirSync(source, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/\.(js|html)$/.test(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  const target = relative(source, path);
  mkdirSync(dirname(join(build, target)), { recursive: true });
  copyFileSync(path, join(build, target));
  files.push(target);
}
for (const file of privateOnly) {
  if (files.includes(basename(file))) throw new Error('The DEV probe collides with an Apps Script source file.');
  copyFileSync(join(root, file), join(build, basename(file)));
  files.push(basename(file));
}

const manifest = read(join(source, 'appsscript.json'));
if ('executionApi' in manifest) throw new Error('Keep executionApi in the DEV manifest overlay.');
Object.assign(manifest, read(join(root, 'dev/appsscript.dev.json')));
writeFileSync(join(build, 'appsscript.json'), JSON.stringify(manifest, null, 2) + '\n');
const { owner_names } = testContext;
const fixtures = loadFixtures().map(({ message, want }) => ({ message, want }));
writeFileSync(join(build, 'DevFixtures.js'), 'const DevFixtures = ' +
  JSON.stringify({ fixtures, rules: bankRules, context: { owner_names } }) + ';\n');
files.push('appsscript.json', 'DevFixtures.js');
writeFileSync(join(build, '.claspignore'), ['**/**', ...files.sort().map((file) => '!' + file.replace(/\\/g, '/')), ''].join('\n'));
console.log('Built the private DEV source and ' + fixtures.length + ' synthetic fixtures.');

if (pushing) {
  const clasp = spawnSync('npx', ['--yes', '--package=@google/clasp@3.4.1', '--',
    'clasp', '--user', 'dev', 'push', '--force'], { cwd: build, stdio: 'inherit' });
  if (clasp.error) throw clasp.error;
  process.exitCode = clasp.status ?? 1;
}
