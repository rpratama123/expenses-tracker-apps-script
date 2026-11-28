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
  return { ok: checks.every((check) => check.ok), checks };
}
