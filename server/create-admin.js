require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('./db');
const { readEmail, readString } = require('./validation');

async function createAdmin() {
  const email = readEmail(process.env.ADMIN_EMAIL || '');
  const password = readString(process.env.ADMIN_PASSWORD || '', 'ADMIN_PASSWORD', { maxLength: 200 });
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters');
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);

  if (existing) {
    db.prepare("UPDATE users SET name = ?, password_hash = ?, role = 'ADMIN' WHERE id = ?").run(
      'Virar Organics Admin',
      passwordHash,
      existing.id
    );
  } else {
    db.prepare(
      "INSERT INTO users (name, email, password_hash, role, phone) VALUES (?, ?, ?, 'ADMIN', NULL)"
    ).run('Virar Organics Admin', email, passwordHash);
  }

  console.log(`Admin ready for ${email}`);
  db.close();
}

createAdmin().catch((err) => {
  console.error(err.message);
  db.close();
  process.exitCode = 1;
});
