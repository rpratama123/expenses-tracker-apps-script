const ClassificationRules = (() => {
  function merchantKey(value) {
    return String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  }

  function matchesPrefix(key, prefix) {
    const normalized = merchantKey(prefix);
    return !!normalized && (key === normalized || key.startsWith(normalized + ' '));
  }

  function confirmCategory(merchant, rules) {
    const key = merchantKey(merchant);
    return rules.confirm_prefixes.some((prefix) => matchesPrefix(key, prefix));
  }

  function isActive(category, categories) {
    return !!category && (!categories || categories.includes(category));
  }

  function knownCategory(item, { rules, merchantRules = [], activeCategories }) {
    const active = (category) => isActive(category, activeCategories);
    if (active(item.category)) return { category: item.category, source: 'rule' };

    const key = merchantKey(item.merchant);
    const prefix = Object.entries(rules.prefix_defaults)
      .find(([label, category]) => active(category) && matchesPrefix(key, label));
    if (prefix) return { category: prefix[1], source: 'prefix' };
    for (const source of ['user', 'model']) {
      const remembered = merchantRules.find((rule) =>
        rule.merchant_key === key && rule.source === source && active(rule.category));
      if (remembered) return { category: remembered.category, source, remembered: true };
    }
    return null;
  }

  function keywordCategory(item, { rules, activeCategories }) {
    const text = String(item.merchant ?? '').toLowerCase();
    const keyword = rules.keywords.find(({ category, contains }) =>
      isActive(category, activeCategories) && contains.some((term) => text.includes(term)));
    return keyword ? { category: keyword.category, source: 'keyword' } : { category: 'other', source: 'other' };
  }

  function classifyCategory(item, options) {
    const known = knownCategory(item, options);
    if (known) return known;
    const { activeCategories, minConfidence = 0.65 } = options;
    try {
      const suggestion = merchantKey(item.merchant) && options.suggest?.(item);
      if (suggestion && isActive(suggestion.category, activeCategories) && Number.isFinite(suggestion.confidence) &&
          suggestion.confidence >= minConfidence && suggestion.confidence <= 1) {
        return { category: suggestion.category, source: 'model', confidence: suggestion.confidence, reason: suggestion.reason };
      }
    } catch (_) {
      // Classification can continue when the optional model is unavailable.
    }

    return keywordCategory(item, options);
  }

  return { merchantKey, confirmCategory, knownCategory, keywordCategory, classifyCategory };
})();

if (typeof module !== 'undefined') module.exports = ClassificationRules;
