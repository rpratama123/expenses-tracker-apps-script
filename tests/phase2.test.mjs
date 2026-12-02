import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import Classifier from '../src/Classifier.js';
import Registry from '../src/Registry.js';
import { classifierRules, loadFixtures } from '../dev/fixtures.mjs';
import { bundledSource, bundlePath, readIndex } from '../dev/rule-index.mjs';

const source = (file) => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
const fixtures = new Map(loadFixtures().map(({ name, message }) => [name, message]));
const digest = (value) => createHash('sha256').update(value).digest('hex');
const offsetDay = 86400000;

class Tab {
  constructor(name) {
    this.name = name;
    this.values = [];
    this.max = 100;
    this.frozen = 0;
    this.hidden = false;
  }

  getLastRow() { return this.values.length; }
  getLastColumn() { return this.values[0]?.length ?? 0; }
  getMaxRows() { return this.max; }
  setFrozenRows(value) { this.frozen = value; }
  isSheetHidden() { return this.hidden; }
  hideSheet() { this.hidden = true; }
  insertRowsAfter(_last, count) { this.max += count; }

  getRange(row, column, rows, columns) {
    const values = this.values;
    const read = (convert) => Array.from({ length: rows }, (_, i) =>
      Array.from({ length: columns }, (_, j) => convert(values[row + i - 1]?.[column + j - 1] ?? '')));
    return {
      setNumberFormats() {},
      setNumberFormat() {},
      getValues: () => read((value) => value),
      getFormulas: () => read((value) => typeof value === 'string' && value.startsWith('=') ? value : ''),
      setValues: (matrix) => {
        assert.equal(matrix.length, rows);
        for (const [i, entry] of matrix.entries()) {
          assert.equal(entry.length, columns);
          const target = values[row + i - 1] ?? (values[row + i - 1] = []);
          for (const [j, value] of entry.entries()) target[column + j - 1] = value;
        }
      },
    };
  }
}

function properties() {
  const values = new Map();
  return {
    getProperty: (key) => values.get(key) ?? null,
    setProperty: (key, value) => values.set(key, value),
    deleteProperty: (key) => values.delete(key),
  };
}

const geminiModels = [
  { name: 'models/gemini-3.8-flash-lite-tts', displayName: 'Gemini TTS', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-3.1-flash-lite', displayName: 'Gemini Flash-Lite', supportedGenerationMethods: ['generateContent'] },
];
const httpResponse = (status, payload) => ({
  getResponseCode: () => status, getContentText: () => JSON.stringify(payload),
});
const geminiResponse = (items) => httpResponse(200, {
  candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(items) }] } }],
});

function harness() {
  const tabs = new Map();
  const messages = [];
  const listCalls = [];
  const modelCalls = [];
  let answerGemini = (_url, _request, inputs) => inputs
    ? geminiResponse(inputs.map(() => ({ category: 'food_drink', confidence: 0.9, reason: 'Restaurant' })))
    : httpResponse(200, { models: geminiModels });
  const scriptProperties = properties();
  const userProperties = properties();
  const cache = new Map();
  let owner = 'owner@example.invalid';
  let instant = Date.parse('2026-11-29T01:00:00Z');
  let busy = false;
  let ids = 0;
  let failMessage = null;
  let failuresRemaining = 0;
  const triggers = [];
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [instant])); }
    static now() { return instant; }
  }
  const spreadsheet = {
    getSheetByName: (name) => tabs.get(name) ?? null,
    insertSheet: (name) => {
      const sheet = new Tab(name);
      tabs.set(name, sheet);
      return sheet;
    },
    deleteSheet: (tab) => tabs.delete(tab.name),
    getOwner: () => ({ getEmail: () => 'owner@example.invalid' }),
  };
  const context = vm.createContext({
    Date: Clock,
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, flush() {} },
    Session: { getEffectiveUser: () => ({ getEmail: () => owner }) },
    LockService: { getScriptLock: () => ({
      tryLock: () => {
        if (busy) return false;
        busy = true;
        return true;
      },
      releaseLock: () => { busy = false; },
    }) },
    PropertiesService: { getScriptProperties: () => scriptProperties, getUserProperties: () => userProperties },
    CacheService: { getUserCache: () => ({
      put: (key, data) => cache.set(key, data), get: (key) => cache.get(key), remove: (key) => cache.delete(key),
    }) },
    ScriptApp: {
      getProjectTriggers: () => [...triggers],
      newTrigger: (name) => ({ timeBased: () => ({ everyMinutes: (minutes) => ({ create: () => {
        const id = 'timer-' + ++ids;
        const trigger = { getUniqueId: () => id, getHandlerFunction: () => name, minutes };
        triggers.push(trigger);
        return trigger;
      } }) }) }),
      deleteTrigger: (trigger) => triggers.splice(triggers.indexOf(trigger), 1),
    },
    Utilities: {
      getUuid: () => 'fixture-id-' + ++ids,
      DigestAlgorithm: { SHA_256: 'SHA_256' },
      computeDigest: (_kind, data) => [...createHash('sha256').update(typeof data === 'string' ? data : Buffer.from(data)).digest()],
      base64DecodeWebSafe: (value) => [...Buffer.from(value, 'base64url')],
      newBlob: (data) => ({ getDataAsString: () => Buffer.from(data).toString('utf8') }),
    },
    UrlFetchApp: {
      fetchAll: (urls) => urls.map(() => ({ getResponseCode: () => 404, getContentText: () => '' })),
      fetch: (url, options) => {
        const request = options.payload ? JSON.parse(options.payload) : null;
        const inputs = request ? JSON.parse(request.contents[0].parts[0].text) : null;
        modelCalls.push({ url, request, inputs });
        return answerGemini(url, request, inputs, options);
      },
    },
    Gmail: { Users: {
      Labels: { list: () => ({ labels: [{ name: 'Bank alerts', id: 'Label_1' }] }) },
      Messages: {
        list: (_user, query) => {
          listCalls.push(query);
          const after = 1000 * Number(/after:(\d+)/.exec(query.q)[1]);
          const before = 1000 * Number(/before:(\d+)/.exec(query.q)[1]);
          const selected = messages.filter((message) => message.internalDate > after && message.internalDate < before &&
            query.q.includes('from:' + message.sender) &&
            (!query.labelIds || query.labelIds.every((label) => message.labelIds.includes(label))))
            .sort((left, right) => right.internalDate - left.internalDate);
          const first = Number(query.pageToken || 0);
          const next = first + query.maxResults;
          const messagesInPage = selected.slice(first, next).map(({ id }) => ({ id }));
          const hasEstimate = query.fields?.includes('resultSizeEstimate');
          if (!messagesInPage.length && !hasEstimate) return null;
          return { messages: messagesInPage, nextPageToken: selected.length > next ? String(next) : undefined,
            ...(hasEstimate ? { resultSizeEstimate: selected.length } : {}) };
        },
        get: (_user, id) => {
          if (failMessage === id && failuresRemaining > 0) {
            failuresRemaining--;
            throw new Error('Temporary test failure');
          }
          return messages.find((message) => message.id === id);
        },
      },
    } },
    spreadsheet,
  });
  for (const file of [
    'Defaults.js', 'BundledRules.js', 'RuleEngine.js', 'Transforms.js', 'EmailAuth.js', 'LedgerRules.js',
    'ClassificationRules.js', 'Classifier.js', 'Store.js', 'Migrations.js', 'Registry.js', 'Poller.js', 'Setup.js', 'Api.js',
  ]) vm.runInContext(source(file), context, { filename: file });
  const invoke = (code) => vm.runInContext(code, context);
  const call = (action, params) => {
    context.params = params;
    return invoke('api(' + JSON.stringify(action) + ', params)');
  };
  const form = ({ days = 90, location = 'any' } = {}) => ({
    owner_names: 'ANDI WIJAYA, A. WIJAYA', timezone: 'Asia/Jakarta', default_currency: 'IDR',
    poll_minutes: 10, backfill_days: days,
    banks: [
      { id: 'mandiri', enabled: true, mail_location: location, label_name: 'Bank alerts' },
      { id: 'jenius', enabled: false, mail_location: 'any' },
    ],
  });
  const setup = (form) => {
    const preview = call('previewSetup', { form });
    assert.equal(preview.ok, true);
    const response = call('completeSetup', { form, token: preview.data.token });
    assert.equal(response.ok, true);
    return preview.data.summary;
  };
  const addMessage = (id, fixture, ago, labelIds = ['INBOX', 'Label_1'], edit = (value) => value) => {
    const sample = edit(fixtures.get(fixture));
    const sender = /\b[\w.]+@[\w.]+/.exec(sample.from)[0];
    messages.push({ id, internalDate: instant - ago, sender, labelIds,
      payload: { mimeType: 'multipart/alternative',
        headers: [{ name: 'From', value: sample.from }, { name: 'Subject', value: sample.subject }, ...sample.headers],
        parts: [
          { mimeType: 'text/plain', body: { data: [...Buffer.from(sample.text, 'utf8')] } },
          { mimeType: 'text/html', body: { data: Buffer.from(sample.html, 'utf8').toString('base64url') } },
        ] },
    });
  };
  return { call, invoke, setup, tabs, triggers, form, addMessage, listCalls, modelCalls, userProperties,
    answerWith: (reply) => { answerGemini = reply; },
    advance: (delta) => { instant += delta; },
    fail: (id, count) => { failMessage = id; failuresRemaining = count; },
    owner: (name) => { owner = name; },
    holdLock: (state) => { busy = state; },
    read: (table) => invoke('Store.open(spreadsheet).rows(' + JSON.stringify(table) + ')'),
  };
}

test('registry verifies raw file bytes, reuses a good cache, and applies a custom override', () => {
  const index = readIndex();
  assert.equal(readFileSync(bundlePath, 'utf8'), bundledSource(index));
  const files = new Map(['index.json', ...index.files.map(({ file }) => file)]
    .map((file) => [file, readFileSync(new URL('../rules/' + file, import.meta.url))]));
  let unavailable = false;
  let corrupt = false;
  const fetchAll = (urls) => urls.map((url) => {
    assert.match(url, /^https:\/\/cdn\.jsdelivr\.net\/gh\/rpratama123\/expenses-tracker-apps-script@rules-v1\/rules\//);
    const file = url.split('/').at(-1);
    const body = corrupt && file === 'mandiri.json' ? Buffer.from('[]') : files.get(file);
    return { getResponseCode: () => unavailable ? 404 : 200, getContentText: () => body.toString(), getContent: () => body };
  });
  corrupt = true;
  assert.throws(() => Registry.download('rules-v1', fetchAll, digest), /integrity/);
  corrupt = false;
  const state = { cache: [], settings: {}, custom: [] };
  const store = {
    rows: (name) => name === '_RuleCache' ? state.cache : state.custom,
    add: (_name, rows) => state.cache.push(...rows),
    patchSettings: (settings) => Object.assign(state.settings, settings),
  };
  const begin = Date.parse('2026-11-29T00:00:00Z');
  const get = (time) => Registry.getActiveRules(store, state.settings, { refresh: true, fetchAll, sha256: digest, now: time });
  const valid = get(begin);
  assert.match(valid.version, /^rules-v1@[0-9a-f]+$/);
  assert.ok(valid.rules.some(({ id }) => id === 'jenius.card_settlement'));
  unavailable = true;
  state.custom.push({ enabled: true, rule_json: JSON.stringify({ ...valid.rules[0], detail: 'Custom failed payment.' }) },
    { enabled: true, rule_json: JSON.stringify({ ...valid.rules[1], minEngine: 'invalid' }) });
  const fallback = get(begin + 2 * offsetDay);
  assert.equal(fallback.version, valid.version);
  assert.equal(fallback.rules[0].detail, 'Custom failed payment.');
  assert.equal(fallback.invalidCustom, 1);
  assert.match(state.settings.last_rules_error, /Rule refresh failed/);
});

test('setup previews without writes, requires the owner, and migrates the exact schema once', () => {
  const app = harness();
  const form = app.form({ days: 7, location: 'label' });
  app.addMessage('match', 'mandiri/m01-qris-debit.eml', offsetDay);
  app.addMessage('unselected-label', 'mandiri/m01-qris-debit.eml', offsetDay, ['INBOX']);
  assert.equal(app.call('setupState').data.installed, false);
  const preview = app.call('previewSetup', { form });
  assert.equal(preview.ok, true);
  assert.equal(preview.data.summary.counts.expense, 1);
  assert.equal(app.tabs.size, 0);
  assert.equal(app.triggers.length, 0);
  assert.equal(app.call('completeSetup', { form: { ...form, backfill_days: 8 }, token: preview.data.token }).ok, false);
  assert.equal(app.tabs.size, 0);
  app.owner('editor@example.invalid');
  assert.equal(app.call('completeSetup', { form, token: preview.data.token }).error, 'Open the Sheet as its owner.');
  app.owner('owner@example.invalid');
  assert.equal(app.call('completeSetup', { form, token: preview.data.token }).ok, true);
  assert.equal(app.tabs.size, 11);
  assert.ok([...app.tabs.values()].every((tab) => tab.frozen === 1));
  assert.equal(app.tabs.get('_RuleCache').hidden, true);
  assert.equal(app.triggers[0].minutes, 10);
  assert.equal(app.read('Expenses').length, 0);
  assert.equal(app.read('Ingestion').length, 0);
  const categories = app.read('Categories').length;
  app.setup(form);
  assert.equal(app.read('Categories').length, categories);
  assert.equal(app.triggers.length, 1);
  assert.equal(app.invoke('Store.open(spreadsheet).safeWriteCheck()'), true);
  assert.equal(app.tabs.has('_selftest'), false);
  app.invoke('Store.open(spreadsheet).patchSettings({schema_version: 2}, "test")');
  const rows = app.read('Audit').length;
  assert.equal(app.call('setupState').error, 'Update the script');
  assert.equal(app.read('Audit').length, rows);
});

test('poller records authenticated outcomes, deduplicates retries, and skips a held lock', () => {
  const app = harness();
  app.addMessage('expense', 'mandiri/m01-qris-debit.eml', 1000);
  app.addMessage('duplicate', 'mandiri/m01-qris-debit.eml', 2000);
  app.addMessage('known-failure', 'mandiri/m05-qris-missing-fields.eml', 3000);
  app.addMessage('forged', 'mandiri/m23-forged-sender.eml', 4000);
  app.addMessage('promo', 'mandiri/m22-unknown-subject-promo.eml', 5000);
  app.addMessage('outgoing', 'mandiri/m36-transfer-same-bank.eml', 6000);
  app.addMessage('outgoing-copy', 'mandiri/m36-transfer-same-bank.eml', 7000);
  app.setup(app.form());
  app.holdLock(true);
  assert.equal(app.invoke('pollMail()').error, 'Another run is in progress.');
  app.holdLock(false);
  app.fail('expense', 1);
  assert.equal(app.invoke('pollMail()').ok, false);
  assert.equal(app.read('Expenses').length, 0);
  assert.equal(app.invoke('pollMail()').ok, true);
  const status = Object.fromEntries(app.read('Ingestion').map((item) => [item.gmail_id, item.status]));
  assert.deepEqual(status, { expense: 'created', duplicate: 'linked', 'known-failure': 'review', forged: 'unverified',
    promo: 'unmatched', outgoing: 'review', 'outgoing-copy': 'linked' });
  const expenses = app.read('Expenses');
  assert.equal(expenses.length, 1);
  assert.equal(expenses[0].amount_minor, 20000);
  assert.equal(app.read('Review').length, 2);
  app.advance(10000);
  assert.equal(app.invoke('pollMail()').ok, true);
  assert.equal(app.read('Expenses').length, 1);
  assert.equal(app.read('Ingestion').length, 7);
});

test('Mandiri and Jenius card settlements enter Review without creating expenses', () => {
  const app = harness();
  app.addMessage('mandiri-settlement', 'mandiri/m10-card-settlement.eml', 1000);
  app.addMessage('jenius-settlement', 'jenius/j12-card-payment-unknown-subject.eml', 2000);
  const form = app.form();
  form.banks[1].enabled = true;
  assert.equal(app.setup(form).counts.review, 2);
  assert.equal(app.invoke('pollMail()').ok, true);
  assert.equal(app.read('Expenses').length, 0);
  const records = app.read('Ingestion');
  assert.equal(records.length, 2);
  assert.ok(records.every((record) => record.status === 'review'));
  const reviews = app.read('Review');
  const candidate = (bank) => JSON.parse(reviews.find((record) => record.bank === bank).candidate_json);
  assert.equal(reviews.length, 2);
  assert.equal(candidate('mandiri').payment_method, 'transfer');
  assert.ok(candidate('mandiri').amount_minor > 0);
  assert.deepEqual(candidate('jenius'), { source_ref: 'gmail:jenius-settlement' });
});

test('a ninety-day backfill follows page tokens across bounded runs', () => {
  const app = harness();
  for (let index = 0; index < 123; index++) {
    app.addMessage('promo-' + index, 'mandiri/m22-unknown-subject-promo.eml', (20 + index / 2) * offsetDay);
  }
  app.addMessage('outside-backfill', 'mandiri/m22-unknown-subject-promo.eml', 96 * offsetDay);
  const preview = app.setup(app.form());
  assert.equal(preview.processed, 50);
  assert.ok(preview.pending > 0);
  const processed = [];
  const pending = [];
  for (let run = 0; run < 3; run++) {
    const result = app.invoke('pollMail()');
    assert.equal(result.ok, true);
    processed.push(result.summary.processed);
    pending.push(result.summary.pending);
    app.advance(10000);
  }
  assert.deepEqual(processed, [50, 50, 23]);
  assert.deepEqual(pending, [1, 1, 0]);
  assert.ok(app.listCalls.some((query) => query.pageToken === '50'));
  assert.ok(app.listCalls.some((query) => query.pageToken === '100'));
  assert.equal(app.read('Ingestion').length, 123);
  assert.ok(app.read('Ingestion').every((record) => record.status === 'unmatched'));
  assert.equal(app.read('Expenses').length, 0);
  assert.equal(app.read('Review').length, 0);
});

test('an empty Gmail search completes its window and allows new mail on the next run', () => {
  const app = harness();
  app.setup(app.form({ days: 0, location: 'label' }));

  app.advance(5 * 60000);
  const empty = app.invoke('pollMail()');
  assert.equal(empty.ok, true);
  assert.equal(empty.summary.errors, 0);
  assert.equal(empty.summary.pending, 0);
  assert.equal(empty.summary.processed, 0);

  app.advance(5 * 60000);
  app.addMessage('new-alert', 'mandiri/m01-qris-debit.eml', 60000);
  const next = app.invoke('pollMail()');
  assert.equal(next.ok, true);
  assert.equal(next.summary.counts.created, 1);
  assert.equal(next.summary.pending, 0);
  assert.equal(app.read('Expenses').length, 1);
});

const testKey = 'example-classifier-key';
const testModel = 'gemini-3.1-flash-lite';

function enableGemini(app) {
  const form = { ...app.form(), gemini_enabled: true, gemini_key: testKey, gemini_model: testModel };
  assert.match(app.call('previewSetup', { form }).error, /Test the Gemini key/);
  const models = app.call('testGeminiKey', { key: testKey }).data.models;
  assert.equal(models.length, 1);
  assert.equal(models[0].id, testModel);
  app.setup(form);
  return form;
}

function addPurchase(app, id, merchant, amount, reference, ago) {
  const update = (body) => body.replaceAll('WARUNG SEDERHANA BAROKAH - ID', merchant)
    .replaceAll('20.000,00', amount).replaceAll('1000000000000000001', reference);
  app.addMessage(id, 'mandiri/m01-qris-debit.eml', ago, ['INBOX', 'Label_1'],
    (message) => ({ ...message, text: update(message.text), html: update(message.html) }));
}

test('one batch classifies new purchases, saves merchant categories and links a confirmation to its expense', () => {
  const app = harness();
  const form = enableGemini(app);
  const setupState = app.call('setupState').data;
  assert.equal(setupState.geminiKeySuffix, testKey.slice(-4));
  assert.ok(!JSON.stringify(setupState).includes(testKey));
  const preview = app.call('previewSetup', { form }).data;
  const replacement = { ...form, gemini_key: 'example-replacement-key' };
  assert.equal(app.call('testGeminiKey', { key: replacement.gemini_key }).ok, true);
  assert.match(app.call('completeSetup', { form: replacement, token: preview.token }).error, /Preview the current choices/);
  addPurchase(app, 'first', 'Example Noodle', '21.000,00', '1000000000000000101', 1000);
  addPurchase(app, 'duplicate', 'Example Duplicate', '22.000,00', '1000000000000000101', 1100);
  addPurchase(app, 'second', 'Example Supplies', '23.000,00', '1000000000000000102', 1200);
  addPurchase(app, 'confirmation', 'Tokopedia Example', '24.000,00', '1000000000000000103', 1300);
  const result = app.invoke('pollMail()');
  assert.equal(result.ok, true);
  assert.equal(result.summary.counts.created, 3);
  assert.equal(result.summary.counts.linked, 1);

  const generation = () => app.modelCalls.filter(({ request }) => request);
  assert.equal(generation().length, 1);
  assert.deepEqual(generation()[0].inputs.map(({ merchant }) => merchant), ['Example Noodle', 'Example Supplies']);
  assert.deepEqual(Object.keys(generation()[0].inputs[0]).sort(), ['amount', 'currency', 'merchant', 'payment_method']);
  assert.ok(generation()[0].request.generationConfig.responseSchema.items.properties.category.enum.includes('food_drink'));
  assert.equal(app.read('MerchantRules').length, 2);
  const review = app.read('Review')[0];
  assert.equal(review.kind, 'confirm_category');
  assert.equal(app.read('Expenses').find((row) => row.id === review.expense_id).category, 'shopping');

  app.advance(60000);
  addPurchase(app, 'repeat', 'EXAMPLE-NOODLE', '25.000,00', '1000000000000000104', 1000);
  const repeat = app.invoke('pollMail()');
  assert.equal(repeat.ok, true);
  assert.equal(repeat.summary.counts.created, 1);
  assert.equal(generation().length, 1);
  assert.equal(app.read('MerchantRules').find(({ merchant_key }) => merchant_key === 'example noodle').use_count, 2);
  assert.equal(app.read('Review').length, 1);
});

test('a rejected or removed Gemini key leaves normal polling on keyword and Other fallback', () => {
  const app = harness();
  enableGemini(app);
  app.answerWith(() => httpResponse(403, {}));
  addPurchase(app, 'invalid-key', 'Example Coffee', '21.000,00', '1000000000000000111', 1000);
  assert.equal(app.invoke('pollMail()').ok, true);
  assert.equal(app.read('Expenses')[0].category_source, 'keyword');
  app.userProperties.deleteProperty('GEMINI_API_KEY');
  app.advance(60000);
  addPurchase(app, 'missing-key', 'Example Unknown', '22.000,00', '1000000000000000112', 1000);
  assert.equal(app.invoke('pollMail()').ok, true);
  assert.equal(app.read('Expenses')[1].category, 'other');
  assert.equal(app.read('MerchantRules').length, 0);
  assert.equal(app.modelCalls.filter(({ request }) => request).length, 1);
});

test('classification caps Gemini requests and accepts only valid active suggestions at the threshold', () => {
  const rows = [];
  const store = { rows: () => [...rows], add: (_table, entries) => { rows.push(...entries); return entries; } };
  const sizes = [];
  const classifier = Classifier.create(store, {
    settings: { gemini_enabled: true, gemini_model: testModel, max_ai_calls_per_run: 99 },
    rules: classifierRules, categories: ['food_drink', 'other'], key: testKey,
    fetch: (_url, options) => {
      const request = JSON.parse(options.payload);
      const items = JSON.parse(request.contents[0].parts[0].text);
      sizes.push(items.length);
      return geminiResponse(items.map((_item, index) => {
        if (index === 0) return { category: 'inactive', confidence: 0.99, reason: 'Inactive' };
        if (index === 1) return { category: 'food_drink', confidence: 0.64, reason: 'Too uncertain' };
        return { category: 'food_drink', confidence: 0.65, reason: 'Food' };
      }));
    },
  });
  const inputs = Array.from({ length: 205 }, (_, index) =>
    ({ merchant: 'Example Shop ' + index, amount_minor: 300, currency: 'USD', payment_method: 'credit_card' }));
  const decisions = classifier.classify(inputs);
  assert.deepEqual(sizes, Array(20).fill(10));
  assert.equal(rows.length, 160);
  assert.equal(decisions[0].source, 'other');
  assert.equal(decisions[1].source, 'other');
  assert.equal(decisions[2].source, 'model');
  assert.equal(decisions[200].source, 'other');
});
