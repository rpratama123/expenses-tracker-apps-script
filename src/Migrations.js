const Migrations = (() => {
  const currentVersion = 1;

  function version(store) {
    if (!store.hasHeader('Settings')) return 0;
    const value = store.settings().schema_version;
    if (!value) return 0;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw new Error('The Sheet schema version is invalid.');
    }
    return Number(value);
  }

  function missingRows(store, name, records) {
    const existing = new Set(store.rows(name).map(({ id }) => id));
    return records.filter(({ id }) => !existing.has(id));
  }

  function migrate_1(store, defaults, tables) {
    for (const name of tables) store.initializeTable(name);
    const categories = defaults.categories.map((record) => ({ ...record, aliases: JSON.stringify(record.aliases) }));
    store.add('Categories', missingRows(store, 'Categories', categories), 'seed_categories');
    store.add('Banks', missingRows(store, 'Banks', defaults.banks), 'seed_banks');
    store.add('PaymentMethods', missingRows(store, 'PaymentMethods', defaults.methods), 'seed_payment_methods');
    const current = store.settings();
    const settings = Object.fromEntries(Object.entries(defaults.settings).filter(([key]) => !(key in current)));
    store.patchSettings({ ...settings, schema_version: currentVersion }, 'Schema version 1');
    store.audit('migrate_1', '', { version: 0 }, { version: 1 }, 'Initialized the Sheet schema');
  }

  function ensureSchema(store, initialize = false) {
    const current = version(store);
    const tables = (typeof module !== 'undefined' ? require('./Store') : Store).tableNames;
    if (current > currentVersion) throw new Error('Update the script');
    if (current === 0 && initialize) {
      const defaults = typeof module !== 'undefined' ? require('./Defaults') : Defaults;
      migrate_1(store, defaults, tables);
      return currentVersion;
    }
    if (current === currentVersion) {
      for (const name of tables) store.table(name);
    }
    return current;
  }

  return { currentVersion, ensureSchema, version };
})();

if (typeof module !== 'undefined') module.exports = Migrations;
