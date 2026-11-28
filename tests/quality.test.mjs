import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import Ajv from 'ajv';
import { parse } from 'acorn';
import { check } from 'recheck';
import { bankRules, loadFixtures } from '../dev/fixtures.mjs';
import { indexWithHashes, readIndex } from '../dev/rule-index.mjs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const json = (path) => JSON.parse(read(path));

test('rule registry schema, layout references, and file hashes', () => {
  const schema = json('rules/schema.json');
  const validate = new Ajv({ strictRequired: false }).compile(schema);
  assert.ok(validate(bankRules), JSON.stringify(validate.errors));
  const ids = new Set();
  for (const rule of bankRules) {
    assert.ok(!ids.has(rule.id), rule.id + ' is duplicated');
    ids.add(rule.id);
    assert.ok(rule.id.startsWith(rule.bank + '.'), rule.id + ' does not match its bank');
    if (!rule.extract) {
      assert.notEqual(rule.outcome, 'expense', rule.id + ' is missing extraction');
      continue;
    }
    const { fields, labels, required, glued = [] } = rule.extract;
    for (const field of required) assert.ok(Object.hasOwn(fields, field), rule.id + ' has an unknown required field');
    if (labels) {
      const aliases = Object.values(labels).flat().map((alias) => alias.toLowerCase());
      assert.equal(aliases.length, new Set(aliases).size, rule.id + ' has a duplicate label');
      for (const field of [...Object.values(fields).flatMap(({ from }) => from), ...glued]) {
        assert.ok(Object.hasOwn(labels, field), rule.id + ' has an unknown label field');
      }
    }
  }
  const index = readIndex();
  assert.deepEqual(index.files.map(({ file }) => file), ['mandiri.json', 'jenius.json', 'keywords.json']);
  assert.deepEqual(index, indexWithHashes(index), 'Run npm run rules:index after editing a rule file');
});

test('every configured extraction regular expression passes a ReDoS check', async () => {
  const patterns = new Map();
  for (const rule of bankRules) {
    if (!rule.extract) continue;
    for (const pattern of [rule.extract.pattern, ...Object.values(rule.extract.fields).map((field) => field.pattern)]) {
      if (pattern && !patterns.has(pattern)) patterns.set(pattern, rule.id);
    }
  }
  for (const [pattern, id] of patterns) {
    const diagnostics = await check(pattern, 'iu', { checker: 'automaton', timeout: 5000 });
    assert.equal(diagnostics.status, 'safe', id + ' has a pattern ReDoS could not verify: ' + pattern);
  }
});

test('template manifest excludes the execution API', () => {
  const manifest = json('src/appsscript.json');
  assert.equal(Object.hasOwn(manifest, 'executionApi'), false);
  assert.equal(json('dev/appsscript.dev.json').executionApi.access, 'MYSELF');
});

function* frontendFiles(directory) {
  for (const entry of readdirSync(new URL(directory + '/', root), { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && /\.(html|js)$/.test(entry.name)) yield entry.parentPath + '/' + entry.name;
  }
}

function inspectAssignments(node, path) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
    const name = node.left.computed ? node.left.property.value : node.left.property.name;
    if (name === 'innerHTML') {
      const literal = node.right.type === 'Literal' && typeof node.right.value === 'string';
      const constantTemplate = node.right.type === 'TemplateLiteral' && node.right.expressions.length === 0;
      assert.ok(node.operator === '=' && (literal || constantTemplate), path + ' assigns data to innerHTML');
    }
  }
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) child.forEach((value) => inspectAssignments(value, path));
    else if (child?.type) inspectAssignments(child, path);
  }
}

test('client code only assigns static markup to innerHTML', () => {
  for (const path of [...frontendFiles('src'), ...frontendFiles('dev/phase0')]) {
    const file = readFileSync(path, 'utf8');
    if (path.endsWith('.js')) {
      inspectAssignments(parse(file, { ecmaVersion: 2020 }), path);
      continue;
    }
    for (const script of file.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/\bsrc\s*=/.test(script[1])) continue;
      const code = script[2].replace(/<\?[\s\S]*?\?>/g, '/* Apps Script template */');
      inspectAssignments(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }), path);
    }
  }
});

test('new fixture drafts contain no original headers or unmarked long digit runs', () => {
  const baseline = json('fixtures/reviewed-synthetic.json');
  const allowedHeaders = new Set([
    'from', 'subject', 'date', 'message-id', 'authentication-results', 'mime-version', 'content-type',
    'content-transfer-encoding',
  ]);
  const allowedSenders = new Set(bankRules.flatMap(({ match }) => match.from));
  for (const { name, message } of loadFixtures()) {
    const file = readFileSync(new URL('fixtures/' + name, root));
    if (createHash('sha256').update(file).digest('hex') === baseline[name]) continue;
    const rawHeaders = file.toString('utf8').split(/\r?\n\r?\n/, 1)[0];
    const headerNames = [...rawHeaders.matchAll(/^([a-z-]+):/gim)].map((match) => match[1].toLowerCase());
    assert.ok(headerNames.every((header) => allowedHeaders.has(header)), name + ' contains unexpected headers');
    assert.ok(allowedSenders.has(message.from), name + ' must use a recognized bank sender without a display name');
    const messageId = message.headers.find(({ name: header }) => header.toLowerCase() === 'message-id')?.value ?? '';
    assert.match(messageId.trim(), /^<fixture-[0-9a-f-]+@example\.invalid>$/, name + ' needs a synthetic Message-ID');
    const authResult = message.headers.filter(({ name: header }) => header.toLowerCase() === 'authentication-results');
    const authPattern = /^mx\.google\.com; dkim=(?:fail|pass header\.d=[a-z.-]+); dmarc=(?:fail|pass header\.from=[a-z.-]+)$/;
    const authValue = authResult[0]?.value.replace(/\s+/g, ' ').trim() ?? '';
    assert.ok(authResult.length === 1 && authPattern.test(authValue), name + ' needs a sanitized authentication header');
    const numbers = (message.text + '\n' + message.html).match(/[0-9]{6,}/g) ?? [];
    assert.ok(numbers.every((digits) => digits.startsWith('000')), name + ' contains an unmarked long digit run');
    assert.doesNotMatch(message.text + '\n' + message.html, /\b[\w.-]+@[\w.-]+\.[a-z]{2,}\b/i, name + ' contains an address');
  }
});
