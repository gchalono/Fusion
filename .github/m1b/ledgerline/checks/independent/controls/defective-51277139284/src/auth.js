const crypto = require('crypto');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 32, 'sha256').toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, hash) {
  return hashPassword(password, salt).hash === hash;
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function parseBearerToken(header) {
  if (typeof header !== 'string') return null;
  const match = header.match(/^Bearer\s+(.+)$/);
  return match ? match[1] : null;
}

module.exports = { hashPassword, verifyPassword, generateToken, parseBearerToken };
