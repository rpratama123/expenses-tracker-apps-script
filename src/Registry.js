const Registry = (() => {
  const refreshIntervalMs = 86400000;
  const maxFiles = 16;
  const maxFileChars = 32000;
  const chunkSize = 16000;
  const url = 'https://cdn.jsdelivr.net/gh/rpratama123/expenses-tracker-apps-script@';
  const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const asList = (items) => items ?? [];

  // Implements the JSON Schema keywords used in the bundled rule schema.
  function conforms(value, schema, root) {
    if (schema.$ref) {
      const target = schema.$ref.split('/').slice(1).reduce((part, key) => part[key], root);
      return conforms(value, target, root);
    }
    if (schema.type === 'object' && !object(value) ||
        schema.type === 'array' && !Array.isArray(value) ||
        schema.type === 'integer' && !Number.isInteger(value) ||
        schema.type === 'string' && typeof value !== 'string' ||
        schema.type === 'boolean' && typeof value !== 'boolean') return false;
    if (owns(schema, 'const') && value !== schema.const) return false;
    if (schema.enum && !schema.enum.includes(value)) return false;
    if (schema.anyOf && !schema.anyOf.some((part) => conforms(value, part, root))) return false;
    if (schema.oneOf && schema.oneOf.filter((part) => conforms(value, part, root)).length !== 1) return false;
    if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) return false;
    if (typeof value === 'string') {
      return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) &&
        (!schema.pattern || new RegExp(schema.pattern, 'u').test(value));
    }
    if (Array.isArray(value)) {
      return value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity) &&
        (!schema.uniqueItems || new Set(value.map((item) => JSON.stringify(item))).size === value.length) &&
        (!schema.items || value.every((item) => conforms(item, schema.items, root)));
    }
    if (!object(value)) return true;
    const keys = Object.keys(value);
    if (keys.length < (schema.minProperties ?? 0) || keys.length > (schema.maxProperties ?? Infinity) ||
        !asList(schema.required).every((key) => owns(value, key))) return false;
    return keys.every((key) => {
      if (schema.propertyNames && !conforms(key, schema.propertyNames, root)) return false;
      if (schema.properties && owns(schema.properties, key)) return conforms(value[key], schema.properties[key], root);
      if (schema.additionalProperties === false) return false;
      return !schema.additionalProperties || conforms(value[key], schema.additionalProperties, root);
    });
  }

  function versionSupported(required) {
    const engine = typeof module === 'undefined' ? RuleEngine : require('./RuleEngine');
    return engine.versionSupported(required);
  }

  function bundle() {
    return typeof module === 'undefined' ? BundledRules : require('./BundledRules');
  }

  function validRule(rule) {
    const schema = bundle().schema;
    if (!object(rule) || typeof rule.minEngine !== 'string' || !/^\d{1,3}\.\d{1,3}(?:\.\d{1,3})?$/.test(rule.minEngine)) return false;
    let checked = rule;
    if (!versionSupported(rule.minEngine) && object(rule.extract?.fields)) {
      // A newer engine may introduce transforms. Keep the match so the owner sees an update.
      const fields = Object.fromEntries(Object.entries(rule.extract.fields).map(([key, field]) =>
        [key, object(field) ? { ...field, transform: 'trim' } : field]));
      checked = { ...rule, extract: { ...rule.extract, fields } };
    }
    if (!conforms([checked], schema, schema) || !rule.id.startsWith(rule.bank + '.')) return false;
    const extraction = checked.extract;
    if (!extraction) return rule.outcome !== 'expense';
    if (!extraction.required.every((name) => owns(extraction.fields, name))) return false;
    if (extraction.labels) {
      const aliases = Object.values(extraction.labels).flat().map((name) => name.toLowerCase());
      const referenced = Object.values(extraction.fields).flatMap(({ from }) => from);
      if (aliases.length !== new Set(aliases).size ||
          [...referenced, ...asList(extraction.glued)].some((name) => !owns(extraction.labels, name))) return false;
    }
    try {
      for (const pattern of [extraction.pattern, ...Object.values(extraction.fields).map((field) => field.pattern)]) {
        if (pattern) new RegExp(pattern, 'iu');
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function validIndex(index) {
    if (!object(index) || index.version !== 1 || !Array.isArray(index.files) ||
        index.files.length < 2 || index.files.length > maxFiles) return false;
    const filenames = new Set();
    for (const item of index.files) {
      if (!object(item) || typeof item.file !== 'string' || typeof item.sha256 !== 'string' ||
          !/^[a-z][a-z0-9_-]{0,60}\.json$/.test(item.file) ||
          item.file === 'index.json' || item.file === 'schema.json' ||
          !/^[0-9a-f]{64}$/.test(item.sha256) || filenames.has(item.file)) return false;
      filenames.add(item.file);
    }
    return filenames.has('keywords.json');
  }

  function validKeywords(data) {
    const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 120;
    const words = (value) => Array.isArray(value) && value.length <= 200 && value.every(text);
    const category = (value) => typeof value === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value);
    return object(data) && object(data.prefix_defaults) &&
      Object.entries(data.prefix_defaults).every(([word, id]) => text(word) && category(id)) &&
      words(data.confirm_prefixes) && Array.isArray(data.keywords) && data.keywords.length <= 100 &&
      data.keywords.every((entry) => object(entry) && category(entry.category) && words(entry.contains));
  }

  function validatePack(pack) {
    if (!object(pack) || !validIndex(pack.index) || !object(pack.files)) {
      throw new Error('The rule index is invalid.');
    }
    const rules = [];
    const ids = new Set();
    for (const { file } of pack.index.files) {
      if (file === 'keywords.json') {
        if (!validKeywords(pack.files[file])) throw new Error('The keyword registry is invalid.');
        continue;
      }
      const records = pack.files[file];
      if (!Array.isArray(records) || !records.length || records.length > 200) throw new Error('A rule file is invalid.');
      for (const rule of records) {
        if (!validRule(rule) || ids.has(rule.id)) throw new Error('A rule does not match the registry schema.');
        ids.add(rule.id);
        rules.push(rule);
      }
    }
    return { rules, keywords: pack.files['keywords.json'] };
  }

  function channel(settings) {
    const requested = settings.rules_pinned_version || settings.rules_channel || 'rules-v1';
    if (!/^(?:rules-v\d+|v?\d+(?:\.\d+){1,2}|rules-v\d+(?:\.\d+){1,2})$/.test(requested)) {
      throw new Error('Use a release tag for the rule channel.');
    }
    return requested;
  }

  function sha256(data) {
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, data);
    return digest.map((byte) => (byte & 255).toString(16).padStart(2, '0')).join('');
  }

  function download(requested, fetchAll, digest) {
    const base = url + requested + '/rules/';
    const [indexResponse] = fetchAll([base + 'index.json']);
    if (indexResponse.getResponseCode() !== 200 || indexResponse.getContentText().length > maxFileChars) {
      throw new Error('The rule index could not be downloaded.');
    }
    const index = JSON.parse(indexResponse.getContentText());
    if (!validIndex(index)) throw new Error('The rule index is invalid.');
    const responses = fetchAll(index.files.map(({ file }) => base + file));
    const files = Object.create(null);
    for (const [position, entry] of index.files.entries()) {
      const response = responses[position];
      if (response.getResponseCode() !== 200 || response.getContentText().length > maxFileChars ||
          digest(response.getContent()) !== entry.sha256) {
        throw new Error('A rule file failed its integrity check.');
      }
      files[entry.file] = JSON.parse(response.getContentText());
    }
    const pack = { index, files };
    validatePack(pack);
    return pack;
  }

  function fetchAll(urls) {
    return UrlFetchApp.fetchAll(urls.map((target) => ({
      url: target, muteHttpExceptions: true, followRedirects: false,
    })));
  }

  function activeCache(store, requested, digest) {
    if (!store) return null;
    const rows = store.rows('_RuleCache').filter((row) => row.registry_key === requested);
    const generations = [];
    for (const row of rows) {
      if (row.part === 0) generations.push([]);
      const parts = generations[generations.length - 1];
      if (parts && (!parts.length || row.digest === parts[0].digest)) parts.push(row);
    }
    for (const parts of generations.reverse()) {
      try {
        if (!parts.every((row, index) => row.part === index)) continue;
        const key = parts[0].digest;
        const serialized = parts.map((row) => JSON.parse(row.data)).join('');
        if (digest(serialized) !== key) continue;
        const pack = JSON.parse(serialized);
        const data = validatePack(pack);
        return { ...data, digest: key };
      } catch (_) {
        // An incomplete cache write leaves the previous verified copy available.
      }
    }
    return null;
  }

  function refreshRules(store, settings, current, io = {}) {
    const requested = channel(settings);
    const digest = io.sha256 ?? sha256;
    const lastAttempt = new Date(io.now ?? Date.now()).toISOString();
    const attemptSettings = { last_rules_refresh_at: lastAttempt, last_rules_channel: requested };
    try {
      const pack = download(requested, io.fetchAll ?? fetchAll, digest);
      const serialized = JSON.stringify(pack);
      const signature = digest(serialized);
      if (signature !== current?.digest) {
        const parts = [];
        for (let offset = 0; offset < serialized.length; offset += chunkSize) {
          parts.push({ registry_key: requested, digest: signature, part: parts.length,
            data: JSON.stringify(serialized.slice(offset, offset + chunkSize)) });
        }
        store.add('_RuleCache', parts, 'rule_cache_updated', '', { files: pack.index.files.length });
      }
      store.patchSettings({ ...attemptSettings, last_rules_error: '', rules_installed_version: requested + '@' + signature.slice(0, 12) }, 'Rule refresh');
      return { ...validatePack(pack), digest: signature };
    } catch (_) {
      store.patchSettings({ ...attemptSettings, last_rules_error: 'Rule refresh failed. Using the last verified rules.' }, 'Rule refresh');
      return current;
    }
  }

  function getActiveRules(store, settings = {}, options = {}) {
    const requested = channel(settings);
    const digest = options.sha256 ?? sha256;
    let cached = activeCache(store, requested, digest);
    const now = options.now ?? Date.now();
    const age = now - Date.parse(settings.last_rules_refresh_at ?? '');
    if (store && options.refresh && settings.rules_auto_update !== 'false' &&
        (!(age < refreshIntervalMs) || requested !== settings.last_rules_channel)) {
      cached = refreshRules(store, settings, cached, { ...options, now });
    }
    const active = cached ?? validatePack(bundle());
    const byId = new Map(active.rules.map((rule) => [rule.id, rule]));
    let invalidCustom = 0;
    for (const row of store?.rows('Custom rules') ?? []) {
      if (String(row.enabled).toLowerCase() !== 'true') continue;
      try {
        const rule = JSON.parse(row.rule_json);
        if (!validRule(rule)) throw new Error('Invalid custom rule.');
        byId.set(rule.id, rule);
      } catch (_) {
        invalidCustom++;
      }
    }
    const rules = [...byId.values()];
    return { rules, keywords: active.keywords, version: cached ? requested + '@' + cached.digest.slice(0, 12) : 'bundled',
      invalidCustom, updateAvailable: rules.some((rule) => !versionSupported(rule.minEngine)) };
  }

  return { getActiveRules, refreshRules, validRule, validIndex, validatePack, download, refreshIntervalMs };
})();

if (typeof module !== 'undefined') module.exports = Registry;
