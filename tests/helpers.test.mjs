import assert from 'node:assert/strict';
import test from 'node:test';
import EmailAuth from '../src/EmailAuth.js';
import Transforms from '../src/Transforms.js';
import LedgerRules from '../src/LedgerRules.js';
import ClassificationRules from '../src/ClassificationRules.js';
import { classifierRules } from '../dev/fixtures.mjs';

test('locale-specific amounts and currency minor units', () => {
  const { named, toMinorUnits, parseManualAmount } = Transforms;
  assert.equal(named.amount_id('Rp 16.000,00'), '16000.00');
  assert.equal(named.amount_en('IDR 13,000.00'), '13000.00');
  assert.equal(named.amount_id('1,38', { currency: 'SGD' }), '1.38');
  assert.equal(named.amount_id('1,000.38', { currency: 'USD' }), '1000.38');
  assert.equal(named.amount_id('10.00,0'), null);
  assert.equal(toMinorUnits('10.805', 2), 1081);
  assert.equal(toMinorUnits('9007199254740992', 0), null);
  for (const [input, minor] of [['13k', 13000], ['25rb', 25000], ['1.5jt', 1500000], ['28.000', 28000]]) {
    assert.equal(parseManualAmount(input, 'IDR'), minor);
  }
  assert.equal(parseManualAmount('12.50', 'USD'), 1250);
  assert.equal(parseManualAmount('0', 'IDR'), null);
});

test('dates, masks, owner names, and recipient layouts', () => {
  const { named, isOwner } = Transforms;
  assert.equal(named.date_id_month(['5 Okt 2026', '08:30:00 WIB']), '2026-10-05T08:30:00+07:00');
  assert.equal(named.date_dmy('29/02/2024 08:30:00'), '2024-02-29T08:30:00+07:00');
  assert.equal(named.date_dmy('29/02/2026 08:30:00'), null);
  assert.equal(named.date_dmy('28/11/2026 25:30:00'), null);
  assert.equal(named.strip_masked_suffix('Example ∗∗∗∗1234'), 'Example');
  assert.equal(named.strip_phone_suffix('SHOP NAME +62800001234 ID'), 'SHOP NAME');
  assert.equal(named.strip_phone_suffix('SHOP NAME SG'), 'SHOP NAME SG');
  for (const block of [
    'Example Person Bank Name - 0000001234', 'Example Person 0000001234 Bank Name - ****1234',
    'Example Person Brandbank - 0000001234', 'Example PersonBank BCA',
  ]) {
    assert.equal(named.split_recipient(block), 'Example Person');
  }
  assert.equal(isOwner('andi  wijaya****1234', ['ANDI WIJAYA'], true), true);
  assert.equal(isOwner('ANDI WIJAYA', ['ANDI WIJAYA'], true), false);
  assert.equal(isOwner('ANDI WIJAYA TEST', ['ANDI WIJAYA']), false);
});

test('domain-bound authentication considers only the Google result and the matching method', () => {
  const headers = (value, name = 'Authentication-Results') => [{ name, value }];
  const domain = 'bankmandiri.co.id';
  for (const [value, dkim, dmarc] of [
    ['mx.google.com; dkim=pass header.i=@' + domain, true, false],
    ['mx.google.com; dmarc=pass (p=REJECT) header.from=' + domain, false, true],
    ['mx.google.com; dkim=pass header.d=other.example header.i=@' + domain, false, false],
    ['mx.google.com; dkim=pass (header.d=' + domain + ') header.d=other.example', false, false],
    ['mx.google.com; dkim=pass reason="copied header.d=' + domain + ' from elsewhere" header.d=other.example', false, false],
    ['mx.google.com; dkim=pass header.i=@' + domain + '.example', false, false],
    ['mx.google.com; dkim=fail header.d=' + domain + '; spf=pass header.from=' + domain, false, false],
    ['outbound.example; dkim=pass header.d=' + domain, false, false],
  ]) {
    assert.deepEqual(EmailAuth.outcomes(headers(value), domain), { dkim, dmarc });
  }
});

test('classification follows the requested precedence and falls back on invalid results', () => {
  const options = { rules: classifierRules, activeCategories: ['utilities', 'shopping', 'food_drink', 'pets', 'other'] };
  const classify = (merchant, extra = {}, category) =>
    ClassificationRules.classifyCategory({ merchant, category }, { ...options, ...extra });
  const merchantRules = [
    { merchant_key: 'klinik hewan', category: 'food_drink', source: 'model' },
    { merchant_key: 'klinik hewan', category: 'pets', source: 'user' },
    { merchant_key: 'tokopedia example', category: 'pets', source: 'user' },
  ];
  let calls = 0;
  const suggest = () => {
    calls++;
    return { category: 'pets', confidence: 0.65, reason: 'Example' };
  };
  assert.deepEqual(classify('Klinik Hewan', { merchantRules, suggest }, 'utilities'), { category: 'utilities', source: 'rule' });
  assert.deepEqual(classify('Tokopedia example', { merchantRules, suggest }), { category: 'shopping', source: 'prefix' });
  assert.deepEqual(classify('Klinik Hewan', { merchantRules, suggest }), { category: 'pets', source: 'user', remembered: true });
  assert.deepEqual(classify('Klinik Hewan', { merchantRules: merchantRules.slice(0, 1), suggest }),
    { category: 'food_drink', source: 'model', remembered: true });
  assert.equal(calls, 0);
  assert.equal(classify('Example merchant', { suggest }).source, 'model');
  assert.equal(calls, 1);
  assert.deepEqual(classify('Klinik Hewan', { suggest: () => ({ category: 'unknown', confidence: 1 }) }),
    { category: 'pets', source: 'keyword' });
  assert.equal(classify('Klinik Hewan', { suggest: () => { throw new Error('Unavailable'); } }).category, 'pets');
  assert.equal(classify('Example merchant', { suggest: () => ({ category: 'pets', confidence: 0.64 }) }).category, 'other');
  assert.equal(ClassificationRules.merchantKey('APPLE.COM/BILL ITUNES.COM'), 'apple com bill itunes com');
  assert.equal(ClassificationRules.confirmCategory('Apple.com/bill example', classifierRules), true);
  assert.equal(ClassificationRules.confirmCategory('ShopeeFood', classifierRules), false);
});

test('deduplication respects priority, time windows and deleted expenses', () => {
  const candidate = {
    gmail_id: 'new', bank: 'mandiri', bank_reference: 'example-ref', payment_method: 'transfer',
    currency: 'IDR', amount_minor: 500, expense_at: '2026-11-01T08:00:00+07:00',
  };
  const matching = { ...candidate, id: 'manual', expense_at: '2026-11-01T01:15:00Z' };
  const prior = [{ ...candidate, gmail_id: 'old', expense_id: 'original' }];
  assert.deepEqual(LedgerRules.emailDuplicate([...prior, candidate], [matching], candidate), { status: 'skip' });
  assert.deepEqual(LedgerRules.emailDuplicate(prior, [matching], candidate),
    { status: 'linked', expense_id: 'original', reason: 'bank_reference' });
  assert.deepEqual(LedgerRules.emailDuplicate([], [matching], candidate),
    { status: 'linked', expense_id: 'manual', reason: 'expense_match' });
  assert.equal(LedgerRules.emailDuplicate([], [matching, { ...matching, id: 'second' }], candidate).status, 'review');
  assert.equal(LedgerRules.emailDuplicate([], [{ ...matching, deleted_at: 'deleted' }], candidate).status, 'new');
  assert.equal(LedgerRules.emailDuplicate([], [{ ...matching, payment_method: 'cash' }], candidate).status, 'new');
  assert.deepEqual(LedgerRules.manualDuplicates([matching], candidate), []);
  const earlier = { ...matching, expense_at: '2026-11-01T00:50:00Z', payment_method: 'cash' };
  assert.deepEqual(LedgerRules.manualDuplicates([earlier], candidate), [earlier]);
});

test('sheet formulas are escaped while non-formula values stay typed', () => {
  for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
    const value = prefix + 'Example';
    assert.equal(LedgerRules.sanitizeCell(value), "'" + value);
  }
  for (const value of ['Example', '2026-11-28', '', 123, false, null]) {
    assert.equal(LedgerRules.sanitizeCell(value), value);
  }
});
