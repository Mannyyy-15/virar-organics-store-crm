const jwt = require('jsonwebtoken');
const db = require('../db');
const { getJwtSecret } = require('../config');

const JWT_SECRET = getJwtSecret();
const JWT_OPTIONS = {
  algorithm: 'HS256',
  issuer: 'virar-organics',
  audience: 'virar-organics-client',
};

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    JWT_SECRET,
    { ...JWT_OPTIONS, expiresIn: '7d' }
  );
}

function requireAuth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  const token = authHeader.slice(7);
  try {
    const payload = jwt.verify(token, JWT_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_OPTIONS.issuer,
      audience: JWT_OPTIONS.audience,
    });
    const user = db
      .prepare('SELECT id, name, email, role, phone FROM users WHERE id = ?')
      .get(payload.id);
    if (!user) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = user;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireRole(...allowedRoles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        error: `Forbidden: requires role ${allowedRoles.join(' or ')}`,
      });
    }
    next();
  };
}

module.exports = { signToken, requireAuth, requireRole };
