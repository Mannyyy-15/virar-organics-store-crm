const { HttpError } = require('./http-error');

function readBody(req) {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
}

function readString(value, field, { required = true, maxLength = 200 } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (typeof value !== 'string') {
    throw new HttpError(400, `${field} must be a string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  if (trimmed.length > maxLength) {
    throw new HttpError(400, `${field} must be at most ${maxLength} characters`);
  }
  return trimmed;
}

function readNumber(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, `${field} must be a number between ${min} and ${max}`);
  }
  return parsed;
}

function readInteger(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER, required = true } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) throw new HttpError(400, `${field} is required`);
    return null;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new HttpError(400, `${field} must be an integer between ${min} and ${max}`);
  }
  return parsed;
}

function readEmail(value) {
  const email = readString(value, 'Email', { maxLength: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, 'Enter a valid email address');
  }
  return email;
}

function readPhone(value, field = 'Phone') {
  const phone = readString(value, field, { maxLength: 30 });
  const digits = phone.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (!/^\d{7,15}$/.test(digits)) {
    throw new HttpError(400, `${field} must contain 7 to 15 digits`);
  }
  return phone;
}

function readPincode(value) {
  const pincode = readString(value, 'Pincode', { maxLength: 10 });
  if (!/^\d{4,10}$/.test(pincode)) {
    throw new HttpError(400, 'Pincode must contain 4 to 10 digits');
  }
  return pincode;
}

function readOneOf(value, allowed, field) {
  if (!allowed.includes(value)) {
    throw new HttpError(400, `${field} must be one of: ${allowed.join(', ')}`);
  }
  return value;
}

module.exports = {
  readBody,
  readString,
  readNumber,
  readInteger,
  readEmail,
  readPhone,
  readPincode,
  readOneOf,
};
