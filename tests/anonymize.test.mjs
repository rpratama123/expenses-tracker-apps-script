import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, unlinkSync } from 'node:fs';
import { relative } from 'node:path';
import test from 'node:test';
import RuleEngine from '../src/RuleEngine.js';
import { bankRules, testContext } from '../dev/fixtures.mjs';

const root = new URL('../', import.meta.url);
const runPython = (args) => execFileSync('python3', args, { cwd: root, encoding: 'utf8' });
const parseDraft = [
  'import json, sys',
  'from pathlib import Path',
  'from tools.read_fixtures import load_fixture',
  'print(json.dumps(load_fixture(Path(sys.argv[1]))))',
].join('\n');

const samples = [
  { path: 'mandiri/m01-qris-debit.eml', options: ['--owner-funding'], outcome: 'expense', method: 'qris_debit',
    original: ['WARUNG SEDERHANA BAROKAH', '****4821', '1000000000000000001'] },
  { path: 'mandiri/m14-transfer-qr-compact.eml', options: [], outcome: 'review', method: 'transfer',
    original: ['RINA KUSUMA', '1000000000014', '****4821'] },
  { path: 'jenius/j02-id-card-usd-phone-suffix.eml', options: [], outcome: 'expense', method: 'credit_card',
    original: ['CLOUDHOST', '18005550199', '400000******1234'] },
  { path: 'mandiri/m23-forged-sender.eml', options: [], outcome: 'unverified', method: undefined,
    original: ['TOKO PALSU', '1000000000000000023'] },
];

for (const { path, options, outcome, method, original } of samples) {
  test('anonymizer sanitizes ' + path, () => {
    const output = runPython(['tools/anonymize.py', 'fixtures/' + path, ...options]);
    const draft = /^Fixture draft: (.+)$/m.exec(output)?.[1];
    assert.ok(draft);
    assert.match(relative(process.cwd(), draft).replace(/\\/g, '/'), /^dev\/anonymized\/[a-z]+-[0-9a-f-]+\.eml$/);
    try {
      const raw = readFileSync(draft, 'utf8');
      const message = JSON.parse(runPython(['-c', parseDraft, draft]));
      const text = message.text + ' ' + message.html;
      assert.doesNotMatch(raw, /^(?:To|Delivered-To|Return-Path|Received|DKIM-Signature):/mi);
      assert.doesNotMatch(raw, /andi\.wijaya@example\.com/i);
      assert.ok(original.every((value) => !text.includes(value)));
      assert.ok((text.match(/[0-9]{6,}/g) ?? []).every((digits) => digits.startsWith('000')));
      const result = RuleEngine.parseEmail(message, bankRules, testContext);
      assert.equal(result.outcome, outcome, result.detail);
      assert.equal(result.fields.payment_method, method);
    } finally {
      unlinkSync(draft);
    }
  });
}
