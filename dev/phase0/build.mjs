import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const buildDir = new URL('../../.build-dev/', import.meta.url);
const sourceFiles = ['Phase0.js', 'Index.html', 'Styles.html', 'Strings.html'];
const menuFile = 'Phase0Menu.js';
const readJson = async (path) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));

await mkdir(buildDir, { recursive: true });
const [manifest, devOverlay] = await Promise.all([
  readJson('./appsscript.json'),
  readJson('../appsscript.dev.json'),
]);
await Promise.all([
  ...sourceFiles.map((file) => copyFile(new URL(file, import.meta.url), new URL(file, buildDir))),
  writeFile(new URL(menuFile, buildDir), 'function onOpen() { phase0AddDevMenu_(); }\n'),
  writeFile(new URL('appsscript.json', buildDir), `${JSON.stringify({ ...manifest, ...devOverlay }, null, 2)}\n`),
  writeFile(new URL('.claspignore', buildDir), `**/**\n${[...sourceFiles, menuFile, 'appsscript.json'].map((file) => `!${file}`).join('\n')}\n`),
]);
console.log('Built the Phase 0 probes in .build-dev/ for the private Apps Script project.');
