const RuleEngine = (() => {
  const version = '1.0';
  const maxBodyLength = 20000;
  const expenseFields = ['bank_reference', 'merchant', 'expense_at', 'currency', 'payment_method', 'category'];
  const htmlEntities = {
    amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"',
    lowast: '∗', ast: '*', bull: '•', ndash: '–', mdash: '—', shy: '',
  };

  function stripHtml(html) {
    let text = '';
    let cursor = 0;
    let skip = '';
    const tags = /<[^<>]*>/g;
    for (let tag = tags.exec(html); tag; tag = tags.exec(html)) {
      if (!skip) text += html.slice(cursor, tag.index) + ' ';
      const marker = /^<(\/?)(script|style)\b/i.exec(tag[0]);
      if (marker) {
        const name = marker[2].toLowerCase();
        if (marker[1] && skip === name) skip = '';
        if (!marker[1] && !skip) skip = name;
      }
      cursor = tags.lastIndex;
    }
    return skip ? text : text + html.slice(cursor);
  }

  function compact(input) {
    return input.replace(/&(?:#([0-9]{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (entity, decimal, hex, name) => {
      if (name) return htmlEntities[name.toLowerCase()] ?? entity;
      const code = decimal ? Number(decimal) : parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : ' ';
    }).replace(/\s+/g, ' ').trim();
  }

  function bodyCandidates(message) {
    const plain = compact(String(message.text ?? '').slice(0, maxBodyLength));
    const html = compact(stripHtml(String(message.html ?? '').slice(0, maxBodyLength)));
    const joined = (plain + ' ' + html).trim().slice(0, maxBodyLength);
    return [...new Set([plain, html, joined])].filter(Boolean);
  }

  function escapePattern(text) {
    return text.replace(/[.*+?^{}()|[\]\\]/g, '\\$&');
  }

  function labelCaptures(text, extract) {
    const labels = new Map();
    for (const [field, aliases] of Object.entries(extract.labels)) {
      for (const alias of aliases) labels.set(alias.toLowerCase(), field);
    }
    const alternatives = [...labels.keys()].sort((left, right) => right.length - left.length);
    const pattern = new RegExp('(?:^| )(' + alternatives.map(escapePattern).join('|') + ')', 'giu');
    const captures = Object.create(null);
    let prior;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const alias = match[1].toLowerCase();
      const key = labels.get(alias);
      const end = pattern.lastIndex;
      const next = text.charAt(end);
      const isGlued = extract.glued?.includes(key) && /^(?:[0-9]|Rp|IDR)/i.test(text.slice(end, end + 3));
      if (next && next !== ' ' && !alias.endsWith(':') && !isGlued) continue;
      if (prior && captures[prior.key] === undefined) captures[prior.key] = text.slice(prior.end, match.index).trim();
      prior = { key, end };
    }
    if (prior && captures[prior.key] === undefined) captures[prior.key] = text.slice(prior.end).trim();
    return captures;
  }

  function fieldInputs(text, extract) {
    const captures = extract.labels
      ? labelCaptures(text, extract)
      : new RegExp(extract.pattern, 'iu').exec(text)?.groups;
    if (!captures) return null;
    const inputs = Object.create(null);
    for (const [field, spec] of Object.entries(extract.fields)) {
      if (Array.isArray(spec.from)) {
        const parts = spec.from.map((capture) => captures[capture]);
        if (parts.every(Boolean)) inputs[field] = parts;
      } else if (captures[spec.from]) {
        inputs[field] = spec.pattern
          ? new RegExp(spec.pattern, 'iu').exec(captures[spec.from])?.[1]
          : captures[spec.from];
      }
    }
    return inputs;
  }

  function extractFields(text, rule, transforms) {
    const inputs = fieldInputs(text, rule.extract);
    if (!inputs) return null;
    const fields = { ...rule.set };
    const currency = fields.currency ?? transforms.named.currency(inputs.currency);
    for (const [field, spec] of Object.entries(rule.extract.fields)) {
      if (inputs[field] !== undefined) {
        fields[field] = transforms.named[spec.transform ?? 'trim'](inputs[field], { currency, tz: spec.tz });
      }
    }
    return rule.extract.required.every((field) => fields[field]) ? fields : null;
  }

  function conditionMatches(condition, values, context, transforms) {
    const value = values[condition.field];
    if (!value) return false;
    if (condition.is_owner) return transforms.isOwner(value, context.owner_names, condition.masked);
    const terms = Array.isArray(condition.contains) ? condition.contains : [condition.contains];
    const normalized = value.toLowerCase();
    return terms.some((term) => normalized.includes(term.toLowerCase()));
  }

  function referenceFromMessage(message) {
    const rfcId = message.headers?.find(({ name }) => name.toLowerCase() === 'message-id')?.value;
    return String(rfcId || message.messageId || message.gmailId || '').trim() || undefined;
  }

  function result(outcome, rule, bank, detail, fields = {}, extra = {}) {
    return { outcome, fields, bank, ruleId: rule?.id ?? null, ruleVersion: rule?.version ?? null, detail, ...extra };
  }

  function decide(rule, values, message, context, transforms) {
    const decision = rule.decisions?.find((step) => conditionMatches(step.if, values, context, transforms))?.then;
    const outcome = decision?.outcome ?? rule.outcome;
    const detail = decision?.detail ?? rule.detail;
    Object.assign(values, decision?.set);
    if (rule.reference === 'message_id') values.bank_reference = referenceFromMessage(message);
    if (outcome === 'ignore') {
      return result(outcome, rule, rule.bank, detail, values.bank_reference ? { bank_reference: values.bank_reference } : {});
    }

    const fields = { bank: rule.bank };
    for (const key of expenseFields) {
      if (values[key]) fields[key] = values[key];
    }
    const notes = rule.notes?.filter((note) => !note.when || values[note.when])
      .map((note) => note.text.replace(/\{([a-z_]+)\}/g, (_, field) => values[field] ?? ''));
    if (notes?.length) fields.note = notes.join('; ');

    const units = transforms.currencyUnits(values.currency, context.currencies);
    if (units === null) {
      fields.amount = values.amount;
      return result('review', rule, rule.bank, 'The transaction currency is unsupported.', fields);
    }
    const amount = transforms.toMinorUnits(values.amount, units);
    if (!(amount > 0)) return result('review', rule, rule.bank, 'The transaction amount is invalid.');
    fields.amount_minor = amount;
    return result(outcome, rule, rule.bank, detail, fields);
  }

  function subjectMatches(rule, subject) {
    return rule.match.subject?.some((text) => subject === text.toLowerCase()) ||
      rule.match.subject_contains?.some((text) => subject.includes(text.toLowerCase()));
  }

  function versionSupported(required) {
    const target = required.split('.').map(Number);
    const current = version.split('.').map(Number);
    for (let index = 0; index < Math.max(target.length, current.length); index++) {
      const delta = (current[index] ?? 0) - (target[index] ?? 0);
      if (delta !== 0) return delta > 0;
    }
    return true;
  }

  function parseEmail(message, rules, context = {}) {
    const transforms = typeof module !== 'undefined' ? require('./Transforms') : Transforms;
    const auth = typeof module !== 'undefined' ? require('./EmailAuth') : EmailAuth;
    const sender = auth.senderAddress(message.from);
    const senderRules = sender ? rules.filter((rule) => rule.match.from.includes(sender)) : [];
    const bank = senderRules[0]?.bank ?? null;
    if (!bank) return result('unmatched', null, null, 'Sender is unknown.');

    const subject = String(message.subject ?? '').trim().toLowerCase();
    const matches = senderRules.filter((rule) => subjectMatches(rule, subject));
    const verification = auth.outcomes(message.headers ?? [], sender.split('@')[1]);
    if (!verification.dkim && !verification.dmarc) {
      return result('unverified', matches[0], bank, 'Sender authentication did not pass for the bank domain.');
    }
    if (!matches.length) return result('unmatched', null, bank, 'Bank subject is unknown.');

    const supported = matches.filter((rule) => versionSupported(rule.minEngine));
    const updateAvailable = supported.length < matches.length;
    const bodies = bodyCandidates(message);
    for (const rule of supported) {
      if (!rule.extract) return result(rule.outcome, rule, rule.bank, rule.detail);
      for (const text of bodies) {
        const values = extractFields(text, rule, transforms);
        if (values) return decide(rule, values, message, context, transforms);
      }
    }
    const rule = supported[0] ?? matches[0];
    const detail = supported.length ? 'Known subject is missing required transaction fields.' : 'Update the rule engine.';
    return result('review', rule, bank, detail, {}, updateAvailable ? { updateAvailable } : {});
  }

  return { parseEmail, maxBodyLength, version, versionSupported };
})();

if (typeof module !== 'undefined') module.exports = RuleEngine;
