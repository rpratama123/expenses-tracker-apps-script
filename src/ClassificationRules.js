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

  function classifyCategory(item, options) {
    const { rules, merchantRules = [], activeCategories, minConfidence = 0.65 } = options;
    const active = (category) => !!category && (!activeCategories || activeCategories.includes(category));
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

    try {
      const suggestion = key && options.suggest?.(item);
      if (suggestion && active(suggestion.category) && Number.isFinite(suggestion.confidence) &&
          suggestion.confidence >= minConfidence && suggestion.confidence <= 1) {
        return { category: suggestion.category, source: 'model', confidence: suggestion.confidence, reason: suggestion.reason };
      }
    } catch (_) {
      // Classification can continue when the optional model is unavailable.
    }

    const text = String(item.merchant ?? '').toLowerCase();
    const keyword = rules.keywords.find(({ category, contains }) =>
      active(category) && contains.some((term) => text.includes(term)));
    return keyword ? { category: keyword.category, source: 'keyword' } : { category: 'other', source: 'other' };
  }

  return { merchantKey, confirmCategory, classifyCategory };
})();

if (typeof module !== 'undefined') module.exports = ClassificationRules;
