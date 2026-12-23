function isEmail(value) { return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function isPassword(value) { return typeof value === 'string' && value.length >= 8; }
function isPositiveInt(value) { return Number.isInteger(value) && value > 0; }
function isCategory(value) { return typeof value === 'string' && value.length >= 1 && value.length <= 50 && value.trim().length > 0; }
function isDate(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false; const d = new Date(`${value}T00:00:00Z`); return d.toISOString().slice(0, 10) === value; }
function isNote(value) { return typeof value === 'string' && value.length <= 500; }
function isMonth(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return false; const m = Number(value.slice(5, 7)); return m >= 1 && m <= 12; }
module.exports = { isEmail, isPassword, isPositiveInt, isCategory, isDate, isNote, isMonth };
