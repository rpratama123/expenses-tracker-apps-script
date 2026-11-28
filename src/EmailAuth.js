const EmailAuth = (() => {
  function senderAddress(from) {
    const text = String(from ?? '').trim();
    const angle = /<([^<>]+)>$/.exec(text);
    const address = (angle ? angle[1] : text).trim().toLowerCase();
    return /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(address) ? address : null;
  }

  function clauses(value) {
    const result = [];
    let clause = '';
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (const character of value) {
      if (escaped) {
        if (!depth) clause += character;
        escaped = false;
      } else if (character === '\\' && (depth || quoted)) {
        if (!depth) clause += character;
        escaped = true;
      } else if (character === '"' && !depth) {
        quoted = !quoted;
        clause += character;
      } else if (character === '(' && !quoted) {
        if (!depth) clause += ' ';
        depth++;
      } else if (character === ')' && depth) {
        depth--;
      } else if (!depth && character === ';' && !quoted) {
        result.push(clause.trim());
        clause = '';
      } else if (!depth) {
        clause += character;
      }
    }
    if (!depth && !quoted) result.push(clause.trim());
    return result;
  }

  function properties(clause) {
    const result = Object.create(null);
    const tokens = /(?:^|\s)([a-z0-9_.-]+)=("(?:[^"\\]|\\.)*"|[^"\s]\S*)/g;
    for (let match = tokens.exec(clause); match; match = tokens.exec(clause)) {
      const [, key, value] = match;
      if (result[key] === undefined) result[key] = value.startsWith('"') ? value.slice(1, -1) : value;
    }
    return result;
  }

  function outcomes(headers, domain) {
    const result = { dkim: false, dmarc: false };
    const trustedHeader = headers.find(({ name, value }) =>
      name.toLowerCase() === 'authentication-results' && /^\s*mx\.google\.com\s*;/i.test(value));
    if (!trustedHeader) return result;
    for (const clause of clauses(trustedHeader.value.toLowerCase()).slice(1)) {
      if (/^dkim=pass(?:\s|$)/.test(clause)) {
        const values = properties(clause);
        const identity = /^[^\s@]*@([a-z0-9.-]+)$/.exec(values['header.i'] ?? '')?.[1];
        result.dkim = result.dkim || (values['header.d'] ?? identity) === domain;
      }
      if (/^dmarc=pass(?:\s|$)/.test(clause)) {
        result.dmarc = result.dmarc || properties(clause)['header.from'] === domain;
      }
    }
    return result;
  }

  return { senderAddress, outcomes };
})();

if (typeof module !== 'undefined') module.exports = EmailAuth;
