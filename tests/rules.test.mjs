import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import RuleEngine from '../src/RuleEngine.js';
import { bankRules, loadFixtures, testContext } from '../dev/fixtures.mjs';

const fixtures = loadFixtures();
const expectedMinor = (amount, currency) => Math.round(Number(amount) * (currency === 'IDR' ? 1 : 100));

for (const { name, want, message } of fixtures) {
  test(name, () => {
    assert.equal(message.subject, want.subject);
    const clock = performance.now();
    const result = RuleEngine.parseEmail(message, bankRules, testContext);
    assert.ok(performance.now() - clock < 50, 'Parser exceeded 50 ms');
    assert.equal(result.bank, want.bank);
    assert.equal(result.outcome, want.outcome);
    for (const field of ['payment_method', 'currency', 'merchant', 'expense_at', 'bank_reference', 'category']) {
      if (field in want) assert.equal(result.fields[field], want[field], field);
    }
    const amount = want.amount ?? want.candidate_amount;
    if (amount) assert.equal(result.fields.amount_minor, expectedMinor(amount, want.currency ?? 'IDR'));
    if (want.bank === 'jenius' && want.outcome === 'expense') {
      assert.equal(result.fields.bank_reference, message.headers.find(({ name }) => name === 'Message-ID').value);
    }
  });
}

test('each bank rule has synthetic fixture coverage', () => {
  const exercised = new Set(fixtures.map(({ message }) => RuleEngine.parseEmail(message, bankRules, testContext).ruleId));
  for (const rule of bankRules) assert.ok(exercised.has(rule.id), rule.id + ' needs a fixture');
});

test('Mandiri still ignores OVO top-ups as stored value', () => {
  const { message } = fixtures.find(({ name }) => name === 'mandiri/m08-topup-gopay.eml');
  const result = RuleEngine.parseEmail({
    ...message, text: message.text.replaceAll('GoPay', 'OVO'), html: message.html.replaceAll('GoPay', 'OVO'),
  }, bankRules, testContext);
  assert.equal(result.outcome, 'ignore');
  assert.equal(result.detail, 'Stored-value top-up.');
});

test('the English Jenius settlement subject is sent to Review', () => {
  const { message } = fixtures.find(({ name }) => name.includes('j12-card-payment'));
  const result = RuleEngine.parseEmail({ ...message, subject: 'You Just Paid Your Jenius Credit Card Bills' },
    bankRules, testContext);
  assert.equal(result.outcome, 'review');
  assert.equal(result.ruleId, 'jenius.card_settlement');
  assert.deepEqual(result.fields, {});
});

test('HTML alternatives can supply fields omitted from plain text', () => {
  const { message } = fixtures.find(({ name }) => name.includes('m01-'));
  const result = RuleEngine.parseEmail({ ...message, text: 'Penerima unknown' }, bankRules, testContext);
  assert.equal(result.outcome, 'expense');
  assert.equal(result.fields.amount_minor, 20000);
});

test('known subject is reviewed when required fields are past the body cap', () => {
  const { message } = fixtures.find(({ name }) => name.includes('m01-'));
  const text = 'x'.repeat(RuleEngine.maxBodyLength) + message.text;
  assert.equal(RuleEngine.parseEmail({ ...message, text, html: '' }, bankRules, testContext).outcome, 'review');
});

test('unverified or unknown senders cannot create candidates', () => {
  const { message } = fixtures.find(({ name }) => name.includes('m01-'));
  const unverified = RuleEngine.parseEmail({ ...message, headers: [] }, bankRules, testContext);
  assert.equal(unverified.outcome, 'unverified');
  assert.deepEqual(unverified.fields, {});
  assert.equal(RuleEngine.parseEmail({
    ...message, from: 'noreply.livin@bankmandiri.co.id.evil.example',
  }, bankRules, testContext).outcome, 'unmatched');
});

test('a known layout for a newer engine signals an update', () => {
  const { message } = fixtures.find(({ name }) => name.includes('m01-'));
  const future = bankRules.map((rule) => ({ ...rule, minEngine: '1.10' }));
  const result = RuleEngine.parseEmail(message, future, testContext);
  assert.equal(result.outcome, 'review');
  assert.equal(result.updateAvailable, true);
});
