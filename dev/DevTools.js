function devSelfTest() {
  const { fixtures, rules, context } = DevFixtures;
  const perRule = {};
  let failed = 0;
  for (const { message, want } of fixtures) {
    try {
      const result = RuleEngine.parseEmail(message, rules, context);
      if (result.ruleId) perRule[result.ruleId] = (perRule[result.ruleId] ?? 0) + 1;
      const format = ['payment_method', 'currency', 'merchant', 'expense_at', 'bank_reference', 'category'];
      const fieldsMatch = format.every((key) => !(key in want) || want[key] === result.fields[key]);
      const amount = want.amount ?? want.candidate_amount;
      const units = Transforms.currencyUnits(want.currency ?? 'IDR');
      const amountMatches = !amount || result.fields.amount_minor === Transforms.toMinorUnits(amount, units);
      if (result.bank !== want.bank || result.outcome !== want.outcome || !fieldsMatch || !amountMatches) failed++;
    } catch (_) {
      failed++;
    }
  }

  const checks = [{
    name: 'rule_engine',
    ok: failed === 0,
    detail: { total: fixtures.length, passed: fixtures.length - failed, failed, perRule },
  }];
  const properties = PropertiesService.getScriptProperties();
  const report = JSON.parse(properties.getProperty('dev_sheet_check_report') ?? 'null');
  const current = report?.buildId === DevFixtures.buildId && Date.now() - report.at < 3600000;
  if (!current) {
    requestDevSheetChecks_();
    checks.push({ name: 'sheet_context', ok: false, detail: 'Waiting for a bound Sheet check. Use DEV validation → Check installation.' });
  } else {
    checks.push(...report.checks);
  }
  return { ok: checks.every((check) => check.ok), checks };
}

function requestDevSheetChecks_() {
  PropertiesService.getScriptProperties().setProperty('dev_sheet_check_requested', DevFixtures.buildId);
}

function devClassifierCheck_(key, settings) {
  const categories = ['food_drink', 'other'];
  const rules = { prefix_defaults: {}, keywords: [{ category: 'food_drink', contains: ['coffee'] }] };
  const sample = { merchant: 'Example Coffee Shop', amount_minor: 300, currency: 'USD', payment_method: 'credit_card' };
  const rows = [];
  const store = { rows: () => [...rows], add: (_table, records) => { rows.push(...records); return records; } };
  const fallbackSettings = { ...settings, gemini_enabled: 'true', gemini_model: 'gemini-example-flash-lite',
    max_ai_calls_per_run: 20, min_confidence: 0.65 };
  const unavailable = () => ({ getResponseCode: () => 403 });
  const rejected = Classifier.create(store, { settings: fallbackSettings, key: 'synthetic-key', rules, categories, fetch: unavailable });
  const missing = Classifier.create(store, { settings: fallbackSettings, key: '', rules, categories });
  if (rejected.classify([sample])[0].source !== 'keyword' || missing.classify([sample])[0].source !== 'keyword' || rows.length) {
    return { ok: false, detail: 'Classification fallback failed.' };
  }
  if (!key) return { ok: true, detail: 'Classification fallback verified.' };
  const available = Classifier.listModels(key);
  if (!available.models?.length) return { ok: false, detail: available.error ?? 'Gemini model discovery failed.' };
  const model = available.models.find(({ id }) => id === settings.gemini_model)?.id ?? available.models[0].id;
  const config = { settings: { ...fallbackSettings, gemini_model: model }, key, rules, categories };
  const first = Classifier.create(store, config).classify([sample])[0];
  let repeatCalls = 0;
  const saved = Classifier.create(store, { ...config, fetch: () => { repeatCalls++; return unavailable(); } })
    .classify([sample])[0];
  const ok = first.source === 'model' && saved.category === first.category && saved.source === 'model' && repeatCalls === 0;
  return { ok, detail: ok ? { classified: rows.length, repeatedRequests: repeatCalls } :
    'Gemini did not save and reuse a validated category.' };
}

function captureDevSheetChecks_(store, settings) {
  const checks = [];
  const check = (name, work, failure) => {
    try {
      const result = work();
      checks.push({ name, ...result });
    } catch (_) {
      checks.push({ name, ok: false, detail: failure });
    }
  };
  check('sheet', () => {
    const version = Migrations.ensureSchema(store);
    const enabledBanks = Poller.enabledBanks(store);
    const timer = managedTriggers_();
    const ok = version === Migrations.currentVersion && settings.setup_completed === 'true' &&
      Boolean(settings.owner_names) && enabledBanks.length > 0 &&
      [5, 10].includes(Number(settings.poll_minutes)) && Number.isFinite(Date.parse(settings.import_from)) &&
      timer.length === 1 && timer[0].getUniqueId() === settings.poll_trigger_id;
    return { ok, detail: { schema: version, tabs: Store.tableNames.length, enabledBanks: enabledBanks.length, timers: timer.length } };
  }, 'Could not verify the Sheet schema or timer.');
  check('safe_writes', () => {
    const ok = store.safeWriteCheck();
    return { ok, detail: ok ? 'Text round-tripped with no formulas.' : 'Scratch Sheet safety check failed.' };
  }, 'Could not verify writes in the scratch Sheet.');
  check('gmail_dry_run', () => {
    const active = Registry.getActiveRules(store, settings);
    const until = Date.now();
    const result = Poller.dryRun(Poller.enabledBanks(store), settings, active, until - 7 * Poller.dayMs, until);
    return { ok: result.errors === 0, detail: result };
  }, 'Gmail dry run failed. Check bank labels and Gmail permission.');
  const key = PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY');
  check('classification', () => devClassifierCheck_(key, settings), 'Classification check failed.');
  const properties = PropertiesService.getScriptProperties();
  properties.setProperty('dev_sheet_check_report', JSON.stringify({ buildId: DevFixtures.buildId, at: Date.now(), checks }));
  properties.deleteProperty('dev_sheet_check_requested');
  return checks.every((item) => item.ok);
}

function runPendingDevSheetSelfTest_(store, settings) {
  const properties = PropertiesService.getScriptProperties();
  if (properties.getProperty('dev_sheet_check_requested') !== DevFixtures.buildId) return false;
  captureDevSheetChecks_(store, settings);
  return true;
}

function runDevSheetChecks() {
  try {
    const ok = setupRead_((store, version, settings) => {
      if (!version || settings.setup_completed !== 'true') throw setupError_('Run Expenses Setup first.');
      return captureDevSheetChecks_(store, settings);
    });
    Store.boundSheet().toast(ok ? 'DEV installation checks passed.' : 'A DEV installation check failed.', 'Expenses');
  } catch (error) {
    SpreadsheetApp.getUi().alert(error.setupMessage ?? 'Could not run DEV installation checks.');
  }
}

function addPhase2DevMenu_() {
  SpreadsheetApp.getUi().createMenu('DEV validation').addItem('Check installation', 'runDevSheetChecks').addToUi();
}
