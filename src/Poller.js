const Poller = (() => {
  const dayMs = 86400000;
  const maxMessages = 50;
  const maxRuntimeMs = 270000;
  const retries = 3;
  const progressKey = 'mail_poll_bank_';

  function bankRules(bank, rules) {
    const permitted = rules.filter((rule) => rule.bank === bank.id);
    const domains = new Set(permitted.flatMap((rule) => rule.match.from).map((sender) => sender.split('@')[1]));
    const extra = String(bank.extra_senders ?? '').split(',')
      .map((sender) => EmailAuth.senderAddress(sender))
      .filter((sender) => sender && domains.has(sender.split('@')[1]));
    if (!extra.length) return permitted;
    return permitted.map((rule) => ({ ...rule, match: { ...rule.match, from: [...new Set([...rule.match.from, ...extra])] } }));
  }

  function buildQuery(bank, rules, since, until, labels = []) {
    const senders = [...new Set(rules.flatMap((rule) => rule.match.from))];
    if (!senders.length) throw new Error('No parser rules are available for this bank.');
    const search = senders.map((sender) => 'from:' + sender);
    const before = Math.ceil(until / 1000);
    const after = Math.max(0, Math.floor(since / 1000) - 1);
    const options = {
      q: (search.length === 1 ? search[0] : '{' + search.join(' ') + '}') + ' after:' + after + ' before:' + before,
      // Gmail can omit the whole response when neither messages nor a page token is present.
      maxResults: maxMessages, fields: 'messages(id),nextPageToken,resultSizeEstimate',
    };
    if (bank.mail_location === 'inbox') options.labelIds = ['INBOX'];
    if (bank.mail_location === 'label') {
      const label = labels.find(({ name }) => name === bank.label_name);
      if (!label) throw new Error('A selected Gmail label is unavailable.');
      options.labelIds = [label.id];
    }
    return options;
  }

  function gmailLabels(banks) {
    return banks.some((bank) => bank.mail_location === 'label') ? Gmail.Users.Labels.list('me').labels ?? [] : [];
  }

  function decode(data) {
    if (!data || !data.length) return '';
    if (typeof data === 'string') {
      const clean = data.replace(/\s/g, '').replace(/\+/g, '-').replace(/\//g, '_');
      data = Utilities.base64DecodeWebSafe(clean.padEnd(Math.ceil(clean.length / 4) * 4, '='));
    }
    return Utilities.newBlob(data).getDataAsString();
  }

  function emailBody(payload) {
    const result = { text: '', html: '' };
    const limit = RuleEngine.maxBodyLength;
    function read(part) {
      const key = part.mimeType === 'text/plain' ? 'text' : part.mimeType === 'text/html' ? 'html' : null;
      if (part.filename || part.headers?.some(({ name, value }) =>
        name.toLowerCase() === 'content-disposition' && /^\s*attachment\b/i.test(value))) return;
      if (key && result[key].length < limit) {
        result[key] = (result[key] + ' ' + decode(part.body?.data)).trim().slice(0, limit);
      }
      for (const child of part.parts ?? []) read(child);
    }
    read(payload);
    return result;
  }

  function fetchMessage(id) {
    const message = Gmail.Users.Messages.get('me', id, { format: 'full' });
    const { payload } = message;
    const headers = payload?.headers ?? [];
    const header = (name) => headers.find((item) => item.name.toLowerCase() === name)?.value ?? '';
    const receivedMs = Number(message.internalDate);
    if (!payload || !Number.isSafeInteger(receivedMs) || receivedMs < 0) throw new Error('Invalid Gmail message.');
    const receipt = { gmailId: id, messageId: header('message-id'), receivedMs, labels: message.labelIds ?? [],
      from: header('from'), subject: header('subject'), headers };
    return { ...receipt, ...emailBody(payload) };
  }

  function digestRef(seed) {
    return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed)
      .slice(0, 3).map((byte) => (byte & 255).toString(16).padStart(2, '0')).join('');
  }

  function sourceRef(id) {
    return 'gmail:' + id;
  }

  function readLedger(store) {
    const ingestion = store.rows('Ingestion');
    const expenses = store.rows('Expenses');
    const reviews = store.rows('Review');
    const source = new Map(expenses.filter((item) => item.source_ref).map((item) => [item.source_ref, item]));
    const draft = new Map();
    for (const review of reviews) {
      try {
        const ref = JSON.parse(review.candidate_json)?.source_ref;
        if (ref) draft.set(review.kind + ':' + ref, review);
      } catch (_) {
        // Unrelated, older Review rows can have an empty candidate.
      }
    }
    return { ingestion, expenses, source, draft, seen: new Map(ingestion.map((record) => [record.gmail_id, record])),
      refs: new Set(reviews.map((review) => review.ref)) };
  }

  function reviewRecord(store, ledger, entry, fields, kind = 'review', expenseId = '') {
    const source = sourceRef(entry.gmail_id);
    const key = kind + ':' + source;
    if (ledger.draft.has(key)) return;
    const seed = kind === 'review' ? source : key;
    let ref = digestRef(seed);
    for (let attempt = 1; ledger.refs.has(ref); attempt++) ref = digestRef(seed + ':' + attempt);
    const row = store.add('Review', [{
      ref, kind, created_at: Store.now(), bank: entry.bank,
      subject: entry.subject, detail: entry.detail, candidate_json: JSON.stringify({ ...fields, source_ref: source }),
      expense_id: expenseId, status: 'open', resolved_at: '',
    }], 'review_opened', entry.detail)[0];
    ledger.refs.add(ref);
    ledger.draft.set(key, row);
  }

  function record(store, ledger, row) {
    const prior = ledger.seen.get(row.gmail_id);
    const saved = store.recordIngestion(row, prior);
    if (!prior) ledger.ingestion.push(saved);
    ledger.seen.set(saved.gmail_id, saved);
    return saved.status;
  }

  function planMessage(store, ledger, email, bank, rules, settings) {
    const parsed = RuleEngine.parseEmail(email, rules, { owner_names: settings.owner_names, currencies: Defaults.currencies });
    const fields = parsed.fields;
    const now = Store.now();
    const ingestion = {
      gmail_id: email.gmailId, message_id_header: email.messageId,
      received_at: new Date(email.receivedMs).toISOString(), bank: bank.id,
      sender: EmailAuth.senderAddress(email.from) ?? '', subject: email.subject, rule_id: parsed.ruleId,
      rule_version: parsed.ruleVersion, bank_reference: fields.bank_reference ?? '', detail: parsed.detail,
      expense_id: '', processed_at: now,
    };
    if (parsed.outcome !== 'expense' && fields.bank_reference) {
      const duplicate = store.findDuplicate(ledger.ingestion, [], { ...fields, gmail_id: email.gmailId });
      if (duplicate.status === 'linked') {
        return { ingestion: { ...ingestion, status: 'linked', expense_id: duplicate.expense_id,
          detail: 'Duplicate bank reference.' } };
      }
    }
    if (parsed.outcome === 'review') {
      return { ingestion: { ...ingestion, status: 'review' }, review: fields };
    }
    if (parsed.outcome !== 'expense') {
      const status = parsed.outcome === 'ignore' ? 'ignored' : parsed.outcome;
      return { ingestion: { ...ingestion, status } };
    }

    const source = sourceRef(email.gmailId);
    const previous = ledger.source.get(source);
    if (previous) return { ingestion: { ...ingestion, status: 'created', expense_id: previous.id }, expense: previous };

    const duplicate = store.findDuplicate(ledger.ingestion, ledger.expenses,
      { ...fields, gmail_id: email.gmailId }, Number(settings.email_duplicate_window_minutes ?? 15));
    if (duplicate.status === 'linked') {
      return { ingestion: { ...ingestion, status: 'linked', expense_id: duplicate.expense_id,
        detail: duplicate.reason === 'bank_reference' ? 'Duplicate bank reference.' : 'Matched an existing expense.' } };
    }
    if (duplicate.status === 'review') {
      return { ingestion: { ...ingestion, status: 'review', detail: 'More than one existing expense matches.' }, review: fields };
    }
    if (duplicate.status === 'skip') return null;

    const expense = {
      id: Utilities.getUuid(), expense_at: fields.expense_at, amount_minor: fields.amount_minor,
      currency: fields.currency, bank: fields.bank, payment_method: fields.payment_method,
      merchant: fields.merchant, note: fields.note, source: 'email', source_ref: source,
      created_at: now, updated_at: now, deleted_at: '',
    };
    return { ingestion: { ...ingestion, status: 'created', expense_id: expense.id }, expense, candidate: fields };
  }

  function rememberExpense(ledger, expense) {
    ledger.expenses.push(expense);
    ledger.source.set(expense.source_ref, expense);
  }

  function writePlan(context, plan, decision) {
    const { store, ledger, active, classifier } = context;
    let { expense } = plan;
    const { ingestion } = plan;
    if (plan.review) reviewRecord(store, ledger, ingestion, plan.review);
    if (decision) {
      expense = store.addExpense({ ...expense, category: decision.category, category_source: decision.source }, 'Bank email');
      rememberExpense(ledger, expense);
    }
    if (expense) {
      classifier.trackUse(expense, ledger.expenses);
      if (ClassificationRules.confirmCategory(expense.merchant, active.keywords)) {
        const fields = { merchant: expense.merchant, category: expense.category, payment_method: expense.payment_method,
          bank: expense.bank, expense_at: expense.expense_at, amount_minor: expense.amount_minor, currency: expense.currency };
        reviewRecord(store, ledger, { ...ingestion, detail: 'Confirm the category for this merchant.' }, fields,
          'confirm_category', expense.id);
      }
    }
    return record(store, ledger, ingestion);
  }

  function tally(target, key) {
    target[key] = (target[key] ?? 0) + 1;
  }

  function defaultSummary() {
    return { processed: 0, counts: {}, rules: {}, pending: 0, errors: 0 };
  }

  function timeLeft(budget) {
    return budget.processed < maxMessages && Date.now() < budget.deadline;
  }

  function list(options, token) {
    return Gmail.Users.Messages.list('me', token ? { ...options, pageToken: token } : options);
  }

  function dryRun(banks, settings, active, since, until = Date.now()) {
    const summary = defaultSummary();
    const budget = { ...summary, deadline: Date.now() + maxRuntimeMs };
    const labels = gmailLabels(banks);
    for (const bank of banks) {
      if (!timeLeft(budget)) break;
      const rules = bankRules(bank, active.rules);
      const options = buildQuery(bank, rules, since, until, labels);
      const page = list({ ...options, maxResults: maxMessages - budget.processed }, '');
      if (page.nextPageToken) budget.pending++;
      for (const item of page.messages ?? []) {
        if (!timeLeft(budget)) {
          budget.pending++;
          break;
        }
        budget.processed++;
        const message = fetchMessage(item.id);
        if (message.receivedMs < since || message.receivedMs >= until ||
            !(options.labelIds ?? []).every((label) => message.labels.includes(label))) continue;
        const parsed = RuleEngine.parseEmail(message, rules, { owner_names: settings.owner_names, currencies: Defaults.currencies });
        tally(budget.counts, parsed.outcome);
        if (parsed.ruleId) tally(budget.rules, parsed.ruleId);
      }
    }
    if (budget.processed >= maxMessages && banks.length > 1) budget.pending++;
    const { deadline, ...result } = budget;
    return result;
  }

  function prepareBatch(context, bank, rules, window, options, budget) {
    const { ledger, store, settings, classifier } = context;
    const size = classifier.canAsk() ? Classifier.batchSize : 1;
    // Earlier messages in this batch participate in dedupe before any model request.
    const pendingLedger = size === 1 ? ledger :
      { ingestion: [...ledger.ingestion], expenses: [...ledger.expenses], source: new Map(ledger.source), seen: new Map(ledger.seen) };
    const batch = [];
    for (const id of window.pending.slice(0, size)) {
      if (!timeLeft(budget)) break;
      budget.processed++;
      const item = { id };
      batch.push(item);
      if (pendingLedger.seen.has(id)) {
        item.skip = true;
        continue;
      }
      try {
        const message = fetchMessage(id);
        if (message.receivedMs < window.since || message.receivedMs >= window.until ||
            !(options.labelIds ?? []).every((label) => message.labels.includes(label))) continue;
        item.receivedMs = message.receivedMs;
        item.plan = planMessage(store, pendingLedger, message, bank, rules, settings);
        if (size > 1 && item.plan) {
          if (item.plan.candidate) rememberExpense(pendingLedger, item.plan.expense);
          pendingLedger.ingestion.push(item.plan.ingestion);
          pendingLedger.seen.set(id, item.plan.ingestion);
        }
      } catch (error) {
        item.error = error;
        break;
      }
    }
    const eligible = batch.filter(({ plan }) => plan?.candidate);
    const classifications = classifier.classify(eligible.map(({ plan }) => plan.candidate));
    eligible.forEach((item, index) => { item.category = classifications[index]; });
    return batch;
  }

  function scanBank(context, bank, budget) {
    const { active, store, ledger, properties, labels, floor } = context;
    const rules = bankRules(bank, active.rules);
    const signature = JSON.stringify([bank.mail_location, bank.label_name, rules.flatMap(({ match }) => match.from), floor]);
    const key = progressKey + bank.id;
    let state = JSON.parse(properties.getProperty(key) ?? 'null') ?? { cursor: floor };
    if (state.signature !== signature) {
      state = { cursor: state.floor === floor ? Math.max(floor, state.cursor) : floor, floor, signature };
    }
    const window = state.window ?? {
      since: Math.max(floor, state.cursor - dayMs), until: Date.now(), nextToken: '', pending: [], exhausted: false,
      retry: 0, latest: state.cursor,
    };
    state.window = window;
    const save = () => properties.setProperty(key, JSON.stringify(state));
    const options = buildQuery(bank, rules, window.since, window.until, labels);
    save();

    scan: while (timeLeft(budget)) {
      if (!window.pending.length) {
        if (window.exhausted) break;
        let page;
        try {
          page = list(options, window.nextToken);
        } catch (error) {
          if (window.nextToken && /invalid.*(?:page|argument)|page.*invalid/i.test(String(error.message))) {
            window.nextToken = '';
            save();
          }
          throw new Error('Could not list bank mail.');
        }
        window.pending = (page.messages ?? []).map(({ id }) => id);
        window.nextToken = page.nextPageToken ?? '';
        window.exhausted = !window.nextToken;
        save();
        if (!window.pending.length) {
          // A page can be empty when Gmail changes results between requests.
          if (window.exhausted) break;
          if (!timeLeft(budget)) break;
          throw new Error('Gmail returned an empty page. Retrying on the next run.');
        }
      }

      const batch = prepareBatch(context, bank, rules, window, options, budget);
      for (const item of batch) {
        if (Date.now() >= budget.deadline) break scan;
        try {
          if (item.error) throw item.error;
          if (item.plan) {
            tally(budget.counts, writePlan(context, item.plan, item.category));
            window.latest = Math.max(window.latest, item.receivedMs);
          } else if (item.skip) {
            tally(budget.counts, 'skip');
          }
        } catch (_) {
          budget.errors++;
          window.retry++;
          save();
          if (window.retry < retries) break scan;
          if (!ledger.seen.has(item.id)) {
            record(store, ledger, { gmail_id: item.id, bank: bank.id, status: 'error',
              detail: 'The message could not be processed after retry.', processed_at: Store.now() });
            tally(budget.counts, 'error');
          }
          window.retry = 0;
          window.pending.shift();
          save();
          // Re-plan the remaining messages against the rows that actually committed.
          continue scan;
        }
        window.retry = 0;
        window.pending.shift();
        save();
      }
    }

    if (!window.pending.length && window.exhausted) {
      state.cursor = Math.max(state.cursor, window.latest, window.until);
      delete state.window;
      save();
    } else {
      budget.pending++;
    }
  }

  function enabledBanks(store) {
    return store.rows('Banks').filter((bank) => String(bank.enabled).toLowerCase() === 'true');
  }

  function run(store, properties, started, currentSettings) {
    const settings = currentSettings ?? store.settings();
    const floor = Date.parse(settings.import_from ?? '');
    if (settings.setup_completed !== 'true' || !Number.isFinite(floor)) throw new Error('Run Expenses Setup first.');
    const banks = enabledBanks(store);
    if (!banks.length) throw new Error('Enable at least one bank.');
    const budget = { ...defaultSummary(), deadline: started + maxRuntimeMs };
    const active = Registry.getActiveRules(store, settings, { refresh: true });
    const ledger = readLedger(store);
    const categories = store.rows('Categories').filter((item) => String(item.active).toLowerCase() === 'true').map(({ id }) => id);
    const classifier = Classifier.create(store, { settings, rules: active.keywords, categories, deadline: budget.deadline,
      key: settings.gemini_enabled === 'true' ? PropertiesService.getUserProperties().getProperty('GEMINI_API_KEY') : '' });
    const labels = gmailLabels(banks);
    const offset = Math.max(0, banks.findIndex((bank) => bank.id === properties.getProperty('mail_poll_next_bank')));
    for (let index = 0; index < banks.length; index++) {
      const position = (offset + index) % banks.length;
      const bank = banks[position];
      if (!timeLeft(budget)) {
        budget.pending += banks.length - index;
        properties.setProperty('mail_poll_next_bank', bank.id);
        break;
      }
      properties.setProperty('mail_poll_next_bank', banks[(position + 1) % banks.length].id);
      try {
        scanBank({ settings, active, store, ledger, properties, classifier, labels, floor }, bank, budget);
      } catch (_) {
        budget.errors++;
        budget.pending++;
      }
    }
    const { deadline, ...summary } = budget;
    const updates = {
      last_poll_result: JSON.stringify(summary),
      last_poll_error: summary.errors ? 'Bank mail processing failed. Open Expenses Setup to check the configuration.' : '',
      rules_installed_version: active.version,
      rules_engine_update_available: active.updateAvailable,
      invalid_custom_rules: active.invalidCustom,
    };
    if (!summary.errors) updates.last_poll_ok_at = Store.now();
    store.patchSettings(updates, 'Mail poll');
    return summary;
  }

  return { buildQuery, bankRules, fetchMessage, dryRun, run, enabledBanks, maxMessages, maxRuntimeMs, dayMs };
})();

function pollMail() {
  const started = Date.now();
  let store;
  try {
    const result = Store.locked(() => {
      const spreadsheet = Store.boundSheet();
      Store.requireOwner(spreadsheet);
      store = Store.open(spreadsheet);
      if (!Migrations.ensureSchema(store)) return { ok: false, error: 'Run Expenses Setup first.' };
      const settings = store.settings();
      if (settings.setup_completed !== 'true') return { ok: false, error: 'Run Expenses Setup first.' };
      try {
        if (typeof runPendingDevSheetSelfTest_ === 'function' && runPendingDevSheetSelfTest_(store, settings)) {
          return { ok: true };
        }
        const summary = Poller.run(store, PropertiesService.getScriptProperties(), started, settings);
        return { ok: summary.errors === 0, summary };
      } catch (_) {
        store.patchSettings({ last_poll_error: 'Mail poll failed. Check Google permissions and bank settings.' }, 'Mail poll failed');
        return { ok: false, error: 'Mail poll failed. Check Google permissions and bank settings.' };
      }
    }, 1000);
    return result ?? { ok: false, error: 'Another run is in progress.' };
  } catch (error) {
    return { ok: false, error: error.message === 'Update the script' ? 'Update the script' : 'Open Expenses Setup to check the Sheet.' };
  }
}

if (typeof module !== 'undefined') module.exports = Poller;
