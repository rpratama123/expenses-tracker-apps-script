function onOpen() {
  SpreadsheetApp.getUi().createMenu('Expenses')
    .addItem('Setup', 'showSetup')
    .addItem('Run import now', 'runImportNow')
    .addItem('Reinstall import timer', 'installTriggers')
    .addItem('Pause automatic import', 'removeTriggers')
    .addToUi();
  if (typeof phase0AddDevMenu_ === 'function') phase0AddDevMenu_();
  if (typeof addPhase2DevMenu_ === 'function') addPhase2DevMenu_();
  try {
    Store.locked(() => Migrations.ensureSchema(Store.open(Store.boundSheet())), 100);
  } catch (_) {
    // The Setup menu can report a schema problem after the owner grants access.
  }
}

function showSetup() {
  Store.requireOwner(Store.boundSheet());
  const page = HtmlService.createTemplateFromFile('ui/Setup').evaluate().setWidth(520).setHeight(680)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
  SpreadsheetApp.getUi().showModalDialog(page, 'Expenses setup');
}

function setupInclude_(file) {
  return HtmlService.createHtmlOutputFromFile('ui/' + file).getContent();
}

function setupError_(message) {
  const error = new Error(message);
  error.setupMessage = message;
  return error;
}

function setupRead_(work) {
  const spreadsheet = Store.boundSheet();
  Store.requireOwner(spreadsheet);
  const result = Store.locked(() => {
    const store = Store.open(spreadsheet);
    const version = Migrations.ensureSchema(store);
    const settings = version ? store.settings() : Defaults.settings;
    const banks = version ? store.rows('Banks') : Defaults.banks;
    return work(store, version, settings, banks);
  });
  if (result === null) throw setupError_('The importer is busy. Try again in a moment.');
  return result;
}

function managedTriggers_() {
  return ScriptApp.getProjectTriggers().filter((trigger) => trigger.getHandlerFunction() === 'pollMail');
}

function getSetupState_() {
  return setupRead_((_store, _version, settings, banks) => {
    const gemini = PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY') ?? '';
    const installed = settings.setup_completed === 'true';
    const timerInstalled = managedTriggers_().some((trigger) => trigger.getUniqueId() === settings.poll_trigger_id);
    const since = settings.last_poll_ok_at || settings.setup_completed_at || '';
    return {
      settings: {
        owner_names: settings.owner_names, timezone: settings.timezone, default_currency: settings.default_currency,
        poll_minutes: Number(settings.poll_minutes), backfill_days: Number(settings.backfill_days),
        gemini_enabled: settings.gemini_enabled === 'true',
        gemini_model: Classifier.modelName(settings.gemini_model),
      },
      banks: banks.map(({ id, label, enabled, mail_location, label_name }) =>
        ({ id, label, enabled: String(enabled).toLowerCase() === 'true', mail_location, label_name })),
      currencies: Object.entries(Defaults.currencies).map(([id, { label }]) => ({ id, label })),
      hasGeminiKey: Boolean(gemini),
      geminiKeySuffix: gemini.length > 4 ? gemini.slice(-4) : '',
      installed, timerInstalled,
      lastSuccess: settings.last_poll_ok_at ?? '',
      lastError: settings.last_poll_error ?? '',
      stale: installed && Date.now() - Date.parse(since) > 3600000,
    };
  });
}

function geminiKey_(input) {
  const key = typeof input === 'string' ? input.trim() : '';
  if (key.length > 250 || /\s/.test(key)) throw setupError_('Enter a valid Gemini API key.');
  return key;
}

function setupDigest_(value) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value)
    .map((byte) => (byte & 255).toString(16).padStart(2, '0')).join('');
}

function testGeminiKey_(input) {
  Store.requireOwner(Store.boundSheet());
  const key = geminiKey_(input) || PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY');
  if (!key) throw setupError_('Enter a Gemini API key.');
  let result;
  try {
    result = Classifier.listModels(key);
  } catch (_) {
    throw setupError_('Could not reach Gemini. Try again.');
  }
  if (result.error) throw setupError_(result.error);
  CacheService.getUserCache().put('expense_gemini_models', JSON.stringify({
    keyHash: setupDigest_(key), ids: result.models.map(({ id }) => id),
  }), 900);
  return { models: result.models };
}

function validateSetup_(form, existingBanks, current, savedKey) {
  if (!form || typeof form !== 'object') throw setupError_('Fill in the setup fields.');
  const owners = String(form.owner_names ?? '').split(',').map((name) => name.trim()).filter(Boolean);
  if (!owners.length || owners.length > 20 || owners.some((name) => name.length > 120)) {
    throw setupError_('Enter the owner names used in your bank alerts, separated by commas.');
  }
  const timezone = String(form.timezone ?? '').trim();
  try {
    if (!/^(?:UTC|[A-Za-z][A-Za-z_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/.test(timezone)) throw new Error('Invalid time zone.');
    if (typeof Intl !== 'undefined') new Intl.DateTimeFormat('en', { timeZone: timezone });
    else Utilities.formatDate(new Date(), timezone, 'yyyy-MM-dd');
  } catch (_) {
    throw setupError_('Enter a valid time zone, such as Asia/Jakarta.');
  }
  const defaultCurrency = String(form.default_currency ?? '');
  if (!Object.prototype.hasOwnProperty.call(Defaults.currencies, defaultCurrency)) {
    throw setupError_('Select a default currency.');
  }
  const minutes = Number(form.poll_minutes);
  if (minutes !== 5 && minutes !== 10) throw setupError_('Select a five- or ten-minute import interval.');
  const backfill = Number(form.backfill_days);
  if (!Number.isInteger(backfill) || backfill < 0 || backfill > 90) {
    throw setupError_('Enter a whole number from 0 to 90 for the import history.');
  }

  if (!Array.isArray(form.banks) || form.banks.length !== existingBanks.length) {
    throw setupError_('Reload Setup to refresh the bank list.');
  }
  const bankInputs = new Map(form.banks.map((bank) => [bank?.id, bank]));
  const banks = existingBanks.map((prior) => {
    const bank = bankInputs.get(prior.id);
    if (!bank || typeof bank.enabled !== 'boolean' || !['any', 'inbox', 'label'].includes(bank.mail_location)) {
      throw setupError_('Choose a mail location for each bank.');
    }
    const label = bank.mail_location === 'label' ? String(bank.label_name ?? '').trim() : '';
    if (bank.enabled && bank.mail_location === 'label' && (!label || label.length > 225)) {
      throw setupError_('Enter the Gmail label name for each enabled bank that uses a label.');
    }
    return { id: prior.id, label: prior.label, enabled: bank.enabled, mail_location: bank.mail_location,
      label_name: label, extra_senders: prior.extra_senders ?? '' };
  });
  if (!banks.some((bank) => bank.enabled)) throw setupError_('Enable at least one bank.');

  const key = geminiKey_(form.gemini_key);
  const enabled = form.gemini_enabled === true;
  const savedModel = Classifier.modelName(current.gemini_model);
  const model = enabled ? Classifier.modelName(form.gemini_model) : savedModel;
  if (enabled) {
    const effectiveKey = key || savedKey;
    if (!effectiveKey) throw setupError_('Enter a key to enable Gemini.');
    const tested = JSON.parse(CacheService.getUserCache().get('expense_gemini_models') ?? 'null');
    const alreadySaved = model && model === savedModel && (!key || key === savedKey);
    if (!alreadySaved && (!model || tested?.keyHash !== setupDigest_(effectiveKey) || !tested.ids.includes(model))) {
      throw setupError_('Test the Gemini key and select an available model.');
    }
  }
  return { settings: {
    owner_names: owners.join(', '), timezone, default_currency: defaultCurrency, poll_minutes: minutes,
    backfill_days: backfill, gemini_enabled: enabled, gemini_model: model,
  }, banks, key };
}

function setupFingerprint_(config) {
  return setupDigest_(JSON.stringify({ settings: config.settings, banks: config.banks, key: config.key }));
}

function previewSetup_(form) {
  const userProperties = PropertiesService.getUserProperties();
  const savedKey = userProperties.getProperty('GEMINI_API_KEY');
  const { config, active } = setupRead_((store, version, settings, existingBanks) => ({
    config: validateSetup_(form, existingBanks, settings, savedKey),
    active: Registry.getActiveRules(version ? store : null, settings),
  }));
  const days = config.settings.backfill_days || 7;
  const until = Date.now();
  let summary;
  try {
    summary = Poller.dryRun(config.banks.filter((bank) => bank.enabled),
      config.settings, active, until - days * Poller.dayMs, until);
  } catch (error) {
    const known = ['A selected Gmail label is unavailable.', 'No parser rules are available for this bank.'];
    throw setupError_(known.includes(error.message) ? error.message : 'Could not preview Gmail. Check permissions and bank settings.');
  }

  const token = Utilities.getUuid();
  CacheService.getUserCache().put('expense_setup_preview', JSON.stringify({ token, fingerprint: setupFingerprint_(config) }), 900);
  return { token, days, summary };
}

function installPollTrigger_(store, minutes, settings) {
  const before = managedTriggers_();
  const selected = String(minutes) === settings.poll_trigger_minutes
    ? before.find((trigger) => trigger.getUniqueId() === settings.poll_trigger_id)
    : null;
  const active = selected ?? ScriptApp.newTrigger('pollMail').timeBased().everyMinutes(minutes).create();
  const id = active.getUniqueId();
  store.patchSettings({ poll_trigger_id: id, poll_trigger_minutes: minutes }, 'Install import timer');
  for (const trigger of before) {
    if (trigger.getUniqueId() !== id) ScriptApp.deleteTrigger(trigger);
  }
}

function completeSetup_(form, token) {
  const userProperties = PropertiesService.getUserProperties();
  const cache = CacheService.getUserCache();
  return setupRead_((store, version, current, existingBanks) => {
    const config = validateSetup_(form, existingBanks, current, userProperties.getProperty('GEMINI_API_KEY'));
    const preview = JSON.parse(cache.get('expense_setup_preview') ?? 'null');
    if (!preview || token !== preview.token || setupFingerprint_(config) !== preview.fingerprint) {
      throw setupError_('Preview the current choices before starting import.');
    }
    if (!version) Migrations.ensureSchema(store, true);
    const bankRows = new Map(store.rows('Banks').map((bank) => [bank.id, bank]));
    for (const bank of config.banks) {
      const before = bankRows.get(bank.id);
      if (Object.keys(bank).some((key) => String(bank[key]) !== String(before[key]))) {
        store.update('Banks', before, bank, 'bank_updated', 'Expenses setup');
      }
    }
    const patch = { ...config.settings };
    if (!current.import_from || Number(current.backfill_days) !== config.settings.backfill_days) {
      patch.import_from = new Date(Date.now() - config.settings.backfill_days * Poller.dayMs).toISOString();
    }
    store.patchSettings(patch, 'Expenses setup');
    if (config.key) userProperties.setProperty('GEMINI_API_KEY', config.key);
    installPollTrigger_(store, config.settings.poll_minutes, current);
    store.patchSettings({ setup_completed: true, setup_completed_at: current.setup_completed_at || Store.now() },
      'Expenses setup complete');
    cache.remove('expense_setup_preview');
    if (typeof requestDevSheetChecks_ === 'function') requestDevSheetChecks_();
    return { installed: true };
  });
}

function installTriggers() {
  try {
    setupRead_((store, _version, settings) => {
      if (settings.setup_completed !== 'true') throw setupError_('Run Expenses Setup first.');
      installPollTrigger_(store, Number(settings.poll_minutes), settings);
      return true;
    });
    Store.boundSheet().toast('Automatic import is scheduled.', 'Expenses');
  } catch (error) {
    SpreadsheetApp.getUi().alert(error.setupMessage ?? 'Open Expenses Setup to check Google permissions.');
  }
}

function removeTriggers() {
  try {
    setupRead_((store, version) => {
      for (const trigger of managedTriggers_()) ScriptApp.deleteTrigger(trigger);
      if (version) store.patchSettings({ poll_trigger_id: '', poll_trigger_minutes: '' }, 'Pause automatic import');
      return true;
    });
    Store.boundSheet().toast('Automatic import is paused.', 'Expenses');
  } catch (_) {
    SpreadsheetApp.getUi().alert('Open Expenses Setup to check Google permissions.');
  }
}

function runImportNow() {
  const result = pollMail();
  if (!result.ok) {
    SpreadsheetApp.getUi().alert(result.error || 'Some mail could not be processed. Check Expenses Setup.');
    return;
  }
  const count = result.summary?.processed ?? 0;
  Store.boundSheet().toast(count + ' messages checked.', 'Expenses');
}
