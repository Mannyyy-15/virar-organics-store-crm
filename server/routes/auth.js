const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { signToken, requireAuth } = require('../middleware/auth');
const { HttpError } = require('../http-error');
const { readBody, readString, readEmail, readPhone } = require('../validation');

const router = express.Router();

router.post('/register', async (req, res) => {
  const body = readBody(req);
  const name = readString(body.name, 'Name', { maxLength: 100 });
  const email = readEmail(body.email);
  const password = readString(body.password, 'Password', { maxLength: 200 });
  const phone = body.phone ? readPhone(body.phone) : null;

  if (password.length < 8) {
    throw new HttpError(400, 'Password must be at least 8 characters');
  }

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    throw new HttpError(409, 'An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let result;
  try {
    result = db
      .prepare('INSERT INTO users (name, email, password_hash, role, phone) VALUES (?, ?, ?, ?, ?)')
      .run(name, email, passwordHash, 'CUSTOMER', phone);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      throw new HttpError(409, 'An account with this email already exists');
    }
    throw err;
  }

  const user = {
    id: result.lastInsertRowid,
    name,
    email,
    role: 'CUSTOMER',
    phone,
  };

  const token = signToken(user);
  res.status(201).json({ token, user });
});

router.post('/login', async (req, res) => {
  const body = readBody(req);
  const email = readEmail(body.email);
  const password = readString(body.password, 'Password', { maxLength: 200 });

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    throw new HttpError(401, 'Invalid email or password');
  }

  const safeUser = {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone,
  };
  const token = signToken(safeUser);
  res.json({ token, user: safeUser });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db
    .prepare('SELECT id, name, email, role, phone, created_at FROM users WHERE id = ?')
    .get(req.user.id);
  if (!user) {
    throw new HttpError(404, 'User not found');
  }
  res.json({ user });
});

module.exports = router;
