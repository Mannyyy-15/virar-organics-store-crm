const isProduction = process.env.NODE_ENV === 'production';

const PLACEHOLDER_SECRETS = new Set([
  'change_me_to_a_long_random_secret_in_production',
  'dev_fallback_secret_change_in_prod',
  'virar_test_webhook_secret_2026',
  'local_development_secret_change_me_before_production',
  'local_development_webhook_secret_change_me',
]);

function isPlaceholder(secret) {
  return !secret || PLACEHOLDER_SECRETS.has(secret) || secret.length < 32;
}

function getJwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || isPlaceholder(secret)) {
    if (isProduction) {
      throw new Error('JWT_SECRET must be set to a long random value in production');
    }
    return 'local_development_jwt_secret_not_for_production';
  }
  return secret;
}

function getPaymentWebhookSecret() {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!secret || isPlaceholder(secret)) {
    if (isProduction) {
      throw new Error('PAYMENT_WEBHOOK_SECRET must be set to a long random value when the test gateway is enabled');
    }
    return 'local_development_webhook_secret_not_for_production';
  }
  return secret;
}

function getAppUrl() {
  return (process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
}

function allowedOrigins() {
  const origins = process.env.APP_URL
    ? process.env.APP_URL.split(',').map((value) => value.trim().replace(/\/$/, ''))
    : ['http://localhost:5173', 'http://127.0.0.1:5173'];
  return origins.filter(Boolean);
}

function isTestGatewayEnabled() {
  if (process.env.ENABLE_TEST_GATEWAY === 'false') return false;
  if (process.env.ENABLE_TEST_GATEWAY === 'true') return true;
  return !isProduction;
}

function assertProductionConfig() {
  if (!isProduction) return;

  getJwtSecret();
  getAppUrl();

  const stripeKey = process.env.STRIPE_SECRET_KEY;
  const stripeWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!stripeKey || !stripeWebhookSecret || stripeWebhookSecret.length < 16) {
    if (!isTestGatewayEnabled()) {
      throw new Error(
        'Production requires STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or ENABLE_TEST_GATEWAY=true with PAYMENT_WEBHOOK_SECRET'
      );
    }
    getPaymentWebhookSecret();
  }
}

module.exports = {
  isProduction,
  getJwtSecret,
  getPaymentWebhookSecret,
  getAppUrl,
  allowedOrigins,
  isTestGatewayEnabled,
  assertProductionConfig,
};
