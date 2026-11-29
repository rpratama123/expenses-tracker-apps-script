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
  if (PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY')) {
    check('gemini', () => {
      const result = phase0CheckGemini_();
      return { ok: result.ok, detail: result.ok ? 'Response schema verified.' : 'Gemini check failed.' };
    }, 'Gemini check failed.');
  }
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
