function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isValidDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function isValidMonthString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return false;
  const [y, m] = value.split('-').map(Number);
  return m >= 1 && m <= 12 && y >= 0;
}

function validateExpenseInput(input, partial = false) {
  const errors = [];
  if (!partial || Object.prototype.hasOwnProperty.call(input, 'amountCents')) {
    if (!isPositiveInteger(input.amountCents)) errors.push('amountCents');
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, 'category')) {
    if (typeof input.category !== 'string' || input.category.length < 1 || input.category.length > 50 || input.category.trim().length === 0) {
      errors.push('category');
    }
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, 'date')) {
    if (!isValidDateString(input.date)) errors.push('date');
  }
  if (Object.prototype.hasOwnProperty.call(input, 'note')) {
    if (typeof input.note !== 'string' || input.note.length > 500) errors.push('note');
  }
  return { valid: errors.length === 0, errors };
}

module.exports = { isValidEmail, isPositiveInteger, isValidDateString, isValidMonthString, validateExpenseInput };
