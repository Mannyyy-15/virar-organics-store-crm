require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const rateLimit = require('express-rate-limit');

const { assertProductionConfig, allowedOrigins, isProduction } = require('./config');
assertProductionConfig();

const db = require('./db');
const seed = require('./seed');
const { releaseExpiredReservations } = require('./jobs');

if (!isProduction) {
  seed();
}

const authRoutes = require('./routes/auth');
const { publicRouter: productPublicRoutes, adminRouter: productAdminRoutes } = require('./routes/products');
const { customerRouter: orderCustomerRoutes, adminRouter: orderAdminRoutes } = require('./routes/orders');
const { publicEnquiryRouter, crmLeadRouter } = require('./routes/leads');
const dashboardRoutes = require('./routes/dashboard');
const { paymentRouter, webhookRouter } = require('./routes/payments');

const app = express();

app.set('trust proxy', 1);
app.use(
  cors({
    origin: allowedOrigins(),
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  })
);

app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many accounts created. Please try again later.' },
});

const enquiryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many enquiries submitted. Please try again later.' },
});

const checkoutLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many orders placed. Please try again later.' },
});

app.use('/api/auth/login', loginLimiter);
app.use('/api/auth/register', registerLimiter);
app.use('/api/enquiries', enquiryLimiter);
app.use('/api/orders', checkoutLimiter);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'Virar Organics API', timestamp: new Date().toISOString() });
});

app.use('/api/auth', authRoutes);
app.use('/api/products', productPublicRoutes);
app.use('/api/orders', orderCustomerRoutes);
app.use('/api/enquiries', publicEnquiryRouter);
app.use('/api/payments', paymentRouter);
app.use('/api/webhooks', webhookRouter);

app.use('/api/admin/products', productAdminRoutes);
app.use('/api/admin/orders', orderAdminRoutes);
app.use('/api/crm/leads', crmLeadRouter);
app.use('/api/crm/dashboard', dashboardRoutes);

const clientDistPath = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDistPath)) {
  app.use(express.static(clientDistPath));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(clientDistPath, 'index.html'));
  });
}

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found' });
});

app.use((err, _req, res, _next) => {
  const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) {
    console.error('Unhandled error:', err);
  }
  res.status(status).json({ error: status === 500 ? 'Internal server error' : err.message });
});

releaseExpiredReservations();
const reaper = setInterval(releaseExpiredReservations, 60 * 1000);
reaper.unref();

if (require.main === module) {
  const PORT = process.env.PORT || 5000;
  const server = app.listen(PORT, () => {
    console.log(`Virar Organics server running on http://localhost:${PORT}`);
  });

  function shutdown() {
    server.close(() => {
      db.close();
      process.exit(0);
    });
  }

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = app;
