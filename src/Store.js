const Store = (() => {
  const columns = {
    Expenses: 'id expense_at amount_minor currency bank payment_method merchant category note source source_ref category_source created_at updated_at deleted_at',
    Review: 'ref kind created_at bank subject detail candidate_json expense_id status resolved_at',
    Ingestion: 'gmail_id message_id_header received_at bank sender subject rule_id rule_version bank_reference status expense_id detail processed_at',
    MerchantRules: 'merchant_key merchant_display category source confidence reason model use_count created_at updated_at',
    Categories: 'id label aliases active',
    Banks: 'id label enabled mail_location label_name extra_senders',
    PaymentMethods: 'id label needs_bank active',
    Settings: 'key value',
    'Custom rules': 'rule_json enabled',
    Audit: 'at expense_id action before_json after_json reason',
    _RuleCache: 'registry_key digest part data',
  };
  const numeric = new Set(['amount_minor', 'rule_version', 'confidence', 'use_count', 'part']);
  const boolean = new Set(['enabled', 'active', 'needs_bank']);
  const fields = (name) => columns[name].split(' ');
  const formats = (name) => fields(name).map((key) => numeric.has(key) || boolean.has(key) ? 'General' : '@');
  const now = () => new Date().toISOString();

  function locked(work, waitMs = 10000) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(waitMs)) return null;
    try {
      return work();
    } finally {
      try {
        SpreadsheetApp.flush();
      } finally {
        lock.releaseLock();
      }
    }
  }

  function boundSheet() {
    const spreadsheet = SpreadsheetApp.getActiveSpreadsheet();
    if (!spreadsheet) throw new Error('Open the Expenses menu in the bound Sheet.');
    return spreadsheet;
  }

  function requireOwner(spreadsheet) {
    const owner = spreadsheet.getOwner()?.getEmail();
    const effective = Session.getEffectiveUser().getEmail();
    if (!owner || owner.toLowerCase() !== String(effective).toLowerCase()) {
      throw new Error('Open the Sheet as its owner.');
    }
  }

  function open(spreadsheet) {
    const checked = new Map();

    function checkTable(name, table) {
      const expected = fields(name);
      if (!table || table.getLastColumn() !== expected.length ||
          table.getRange(1, 1, 1, expected.length).getValues()[0].join('\u0000') !== expected.join('\u0000')) {
        throw new Error('Unexpected headers in the ' + name + ' tab.');
      }
      checked.set(name, table);
      return table;
    }

    function table(name) {
      return checked.get(name) ?? checkTable(name, spreadsheet.getSheetByName(name));
    }

    function initializeTable(name) {
      const tab = spreadsheet.getSheetByName(name) ?? spreadsheet.insertSheet(name);
      const expected = fields(name);
      if (!tab.getLastRow()) {
        tab.getRange(1, 1, 1, expected.length).setValues([expected]);
        const rowFormats = formats(name);
        const rows = tab.getMaxRows() - 1;
        if (rows > 0) tab.getRange(2, 1, rows, expected.length).setNumberFormats(Array(rows).fill(rowFormats));
      }
      checkTable(name, tab);
      tab.setFrozenRows(1);
      if (name === '_RuleCache' && !tab.isSheetHidden()) tab.hideSheet();
    }

    function hasHeader(name) {
      return (spreadsheet.getSheetByName(name)?.getLastRow() ?? 0) > 0;
    }

    function rows(name) {
      const tab = table(name);
      const last = tab.getLastRow();
      if (last < 2) return [];
      return tab.getRange(2, 1, last - 1, fields(name).length).getValues()
        .map((values, index) => ({
          ...Object.fromEntries(fields(name).map((key, column) => [key, values[column]])),
          row: index + 2,
        }))
        .filter((record) => record[fields(name)[0]] !== '');
    }

    function put(name, first, records) {
      if (!records.length) return;
      const tab = table(name);
      const missing = first + records.length - 1 - tab.getMaxRows();
      if (missing > 0) tab.insertRowsAfter(tab.getMaxRows(), missing);
      const keys = fields(name);
      const range = tab.getRange(first, 1, records.length, keys.length);
      const ledger = typeof module !== 'undefined' ? require('./LedgerRules') : LedgerRules;
      const values = records.map((record) => keys.map((key) => {
        const value = record[key] ?? '';
        return numeric.has(key) || boolean.has(key) ? ledger.sanitizeCell(value) : ledger.sanitizeCell(String(value));
      }));
      range.setNumberFormats(Array(records.length).fill(formats(name)));
      range.setValues(values);
    }

    function append(name, records) {
      const first = table(name).getLastRow() + 1;
      put(name, first, records);
      return first;
    }

    function audit(action, expenseId, before, after, reason) {
      append('Audit', [{
        at: now(), expense_id: expenseId ?? '', action,
        before_json: before === null ? '' : JSON.stringify(before),
        after_json: after === null ? '' : JSON.stringify(after),
        reason: reason ?? '',
      }]);
    }

    function add(name, records, action, reason, auditAfter) {
      if (!records.length) return [];
      const first = append(name, records);
      audit(action, name === 'Expenses' ? records[0].id : '',
        null, auditAfter ?? (records.length === 1 ? records[0] : { count: records.length }), reason);
      return records.map((record, index) => ({ ...record, row: first + index }));
    }

    function update(name, prior, next, action, reason) {
      const { row, ...before } = prior;
      put(name, row, [next]);
      audit(action, name === 'Expenses' ? next.id : '', before, next, reason);
      return { ...next, row };
    }

    function patchSettings(patch, reason, existing = rows('Settings')) {
      const byKey = new Map(existing.map((item) => [item.key, item]));
      const fresh = [];
      const before = {};
      const after = {};
      for (const [key, value] of Object.entries(patch)) {
        const prior = byKey.get(key);
        const next = { key, value: String(value ?? '') };
        if (prior && String(prior.value) === next.value) continue;
        if (prior) put('Settings', prior.row, [next]);
        else fresh.push(next);
        before[key] = prior?.value ?? null;
        after[key] = next.value;
      }
      if (fresh.length) append('Settings', fresh);
      if (Object.keys(after).length) audit('settings_updated', '', before, after, reason);
    }

    function settings() {
      return Object.fromEntries(rows('Settings').map(({ key, value }) => [key, String(value)]));
    }

    function addExpense(expense, reason) {
      return add('Expenses', [expense], 'expense_created', reason)[0];
    }

    function recordIngestion(record, prior) {
      if (prior) return update('Ingestion', prior, record, 'ingestion_updated');
      return add('Ingestion', [record], 'ingestion_recorded')[0];
    }

    function findDuplicate(ingestion, expenses, candidate, minutes) {
      const ledger = typeof module !== 'undefined' ? require('./LedgerRules') : LedgerRules;
      return ledger.emailDuplicate(ingestion, expenses, candidate, minutes);
    }

    function safeWriteCheck() {
      const name = '_selftest';
      if (spreadsheet.getSheetByName(name)) return false;
      const scratch = spreadsheet.insertSheet(name);
      try {
        const ledger = typeof module !== 'undefined' ? require('./LedgerRules') : LedgerRules;
        const inputs = ['=1+1', '+123', '-123', '@example', '\t=1+1', '\r=1+1', 'example'];
        const range = scratch.getRange(1, 1, inputs.length, 1);
        range.setNumberFormat('@');
        range.setValues(inputs.map((value) => [ledger.sanitizeCell(value)]));
        return range.getFormulas().every(([formula]) => formula === '') &&
          range.getValues().every(([value], index) =>
            value === inputs[index] || value === ledger.sanitizeCell(inputs[index]));
      } finally {
        spreadsheet.deleteSheet(scratch);
      }
    }

    return { hasHeader, initializeTable, rows, settings, patchSettings, add, update, audit, addExpense,
      recordIngestion, findDuplicate, safeWriteCheck, table };
  }

  return { open, locked, boundSheet, requireOwner, fields, tableNames: Object.keys(columns), now };
})();

if (typeof module !== 'undefined') module.exports = Store;
