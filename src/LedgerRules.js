const LedgerRules = (() => {
  function sanitizeCell(value) {
    return typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  }

  function matchExpenseWindow(expenses, candidate, minutes, requireBankAndMethod) {
    const at = Date.parse(candidate.expense_at);
    const window = minutes * 60000;
    return expenses.filter((expense) =>
      !expense.deleted_at && expense.id !== candidate.id &&
      expense.amount_minor === candidate.amount_minor && expense.currency === candidate.currency &&
      (!requireBankAndMethod || ((expense.bank || '') === (candidate.bank || '') &&
        expense.payment_method === candidate.payment_method)) &&
      Math.abs(Date.parse(expense.expense_at) - at) <= window);
  }

  function emailDuplicate(ingestion, expenses, candidate, minutes = 15) {
    if (candidate.gmail_id && ingestion.some((item) => item.gmail_id === candidate.gmail_id)) {
      return { status: 'skip' };
    }
    const prior = candidate.bank_reference && ingestion.find((item) =>
      item.bank === candidate.bank && item.bank_reference === candidate.bank_reference);
    if (prior) return { status: 'linked', expense_id: prior.expense_id || null, reason: 'bank_reference' };

    const matches = matchExpenseWindow(expenses, candidate, minutes, true);
    if (matches.length > 1) return { status: 'review', reason: 'multiple_matches' };
    if (matches.length === 1) return { status: 'linked', expense_id: matches[0].id, reason: 'expense_match' };
    return { status: 'new' };
  }

  function manualDuplicates(expenses, candidate, minutes = 10) {
    return matchExpenseWindow(expenses, candidate, minutes, false);
  }

  return { sanitizeCell, emailDuplicate, manualDuplicates };
})();

if (typeof module !== 'undefined') module.exports = LedgerRules;
