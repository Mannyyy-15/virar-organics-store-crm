const express = require('express');
const crypto = require('crypto');
const Stripe = require('stripe');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { getAppUrl, getPaymentWebhookSecret, isTestGatewayEnabled } = require('../config');
const { HttpError } = require('../http-error');
const { readBody, readInteger, readString } = require('../validation');
const { failOrderReservation } = require('../jobs');

const paymentRouter = express.Router();
const webhookRouter = express.Router();

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const TEST_GATEWAY_ENABLED = isTestGatewayEnabled();
const APP_URL = getAppUrl();

const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;

function signTestWebhook(rawPayload) {
  return crypto.createHmac('sha256', getPaymentWebhookSecret()).update(rawPayload).digest('hex');
}

function amountToMinorUnits(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) {
    return null;
  }
  return Math.round(amount * 100);
}

function sqliteDateTime(date) {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function processPaymentWebhook({
  eventId,
  provider,
  eventType,
  orderId,
  gatewayPaymentId,
  expectedAmountMinor,
  expectedSessionId,
  rawPayload,
}) {
  const order = db
    .prepare('SELECT id, status, payment_status, payment_method, total_amount, gateway_session_id FROM orders WHERE id = ?')
    .get(orderId);

  if (!order || order.payment_method !== 'ONLINE') {
    return { duplicate: false, updated: false, ignored: true };
  }

  if (expectedAmountMinor !== undefined && amountToMinorUnits(order.total_amount) !== expectedAmountMinor) {
    return { duplicate: false, updated: false, amountMismatch: true };
  }

  if (expectedSessionId && order.gateway_session_id && order.gateway_session_id !== expectedSessionId) {
    return { duplicate: false, updated: false, sessionMismatch: true };
  }

  const tx = db.transaction(() => {
    try {
      db.prepare(
        `INSERT INTO webhook_events (event_id, provider, event_type, order_id, payload)
         VALUES (?, ?, ?, ?, ?)`
      ).run(eventId, provider, eventType, orderId, rawPayload);
    } catch (err) {
      if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
        return { duplicate: true, updated: false };
      }
      throw err;
    }

    const updateRes = db
      .prepare(
        `UPDATE orders
         SET status = 'Paid',
             payment_status = 'PAID',
             gateway_payment_id = COALESCE(gateway_payment_id, ?),
             reserved_until = NULL,
             paid_at = COALESCE(paid_at, datetime('now')),
             updated_at = datetime('now')
         WHERE id = ? AND status = 'Pending' AND payment_status = 'UNPAID'`
      )
      .run(gatewayPaymentId || null, orderId);

    return { duplicate: false, updated: updateRes.changes > 0 };
  });

  return tx.immediate();
}

async function refundPaidOrder(order) {
  const paymentId = String(order.gateway_payment_id || '');
  if (!paymentId.startsWith('pi_')) {
    return null;
  }
  if (!stripe) {
    throw new HttpError(409, 'Stripe is not configured, so this online payment cannot be refunded automatically');
  }

  const refund = await stripe.refunds.create({
    payment_intent: paymentId,
    reason: 'requested_by_customer',
  });
  return refund.id;
}

paymentRouter.post('/create-session', requireAuth, async (req, res) => {
  const body = readBody(req);
  const orderId = readInteger(body.order_id, 'order_id', { min: 1 });

  const order = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, req.user.id);
  if (!order) {
    throw new HttpError(404, 'Order not found');
  }
  if (order.payment_method !== 'ONLINE') {
    throw new HttpError(400, 'This order does not require online payment');
  }
  if (order.payment_status === 'PAID' || order.status !== 'Pending') {
    throw new HttpError(400, 'Order is already paid or cannot be paid');
  }

  if (stripe) {
    const amountMinor = amountToMinorUnits(order.total_amount);
    if (amountMinor === null) {
      throw new HttpError(500, 'Invalid order amount');
    }

    try {
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        payment_method_types: ['card'],
        client_reference_id: String(order.id),
        line_items: [
          {
            price_data: {
              currency: 'inr',
              product_data: { name: `Virar Organics Order ${order.order_number}` },
              unit_amount: amountMinor,
            },
            quantity: 1,
          },
        ],
        metadata: {
          order_id: String(order.id),
          order_number: order.order_number,
        },
        success_url: `${APP_URL}/orders?payment=success&order=${encodeURIComponent(order.order_number)}`,
        cancel_url: `${APP_URL}/orders?payment=cancelled&order=${encodeURIComponent(order.order_number)}`,
      });

      db.prepare(
        `UPDATE orders
         SET gateway_session_id = ?, reserved_until = ?, updated_at = datetime('now')
         WHERE id = ? AND status = 'Pending' AND payment_status = 'UNPAID'`
      ).run(session.id, sqliteDateTime(new Date(Date.now() + 30 * 60 * 1000)), order.id);

      return res.json({ mode: 'stripe', checkoutUrl: session.url, sessionId: session.id });
    } catch (err) {
      console.error('Stripe session error:', err);
      throw new HttpError(500, 'Failed to create Stripe checkout session');
    }
  }

  if (!TEST_GATEWAY_ENABLED) {
    throw new HttpError(503, 'Online payments are not configured for this store');
  }

  const sessionId = `test_sess_${order.id}_${crypto.randomBytes(8).toString('hex')}`;
  const updateRes = db
    .prepare(
      `UPDATE orders
       SET gateway_session_id = ?, reserved_until = ?, updated_at = datetime('now')
       WHERE id = ? AND status = 'Pending' AND payment_status = 'UNPAID'`
    )
    .run(sessionId, sqliteDateTime(new Date(Date.now() + 30 * 60 * 1000)), order.id);

  if (updateRes.changes === 0) {
    throw new HttpError(400, 'Order is already paid or cannot be paid');
  }

  return res.json({
    mode: 'test_gateway',
    sessionId,
    orderId: order.id,
    orderNumber: order.order_number,
    amount: order.total_amount,
  });
});

paymentRouter.post('/test-gateway/complete', requireAuth, async (req, res) => {
  if (!TEST_GATEWAY_ENABLED) {
    throw new HttpError(404, 'Not found');
  }

  const body = readBody(req);
  const orderId = readInteger(body.order_id, 'order_id', { min: 1 });
  const order = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, req.user.id);

  if (!order || order.payment_method !== 'ONLINE') {
    throw new HttpError(404, 'Order not found');
  }
  if (order.status !== 'Pending' || order.payment_status !== 'UNPAID') {
    throw new HttpError(400, 'Order is already paid or cannot be paid');
  }

  const sessionId = body.session_id
    ? readString(body.session_id, 'session_id', { maxLength: 200 })
    : order.gateway_session_id;
  if (!sessionId) {
    throw new HttpError(400, 'No payment session exists for this order');
  }

  const eventId = `evt_test_${order.id}_${crypto.randomBytes(6).toString('hex')}`;
  const paymentId = `pay_test_${crypto.randomBytes(6).toString('hex')}`;
  const payloadObj = {
    id: eventId,
    type: 'payment.succeeded',
    data: {
      order_id: order.id,
      order_number: order.order_number,
      session_id: sessionId,
      payment_id: paymentId,
      amount: order.total_amount,
    },
  };
  const rawPayload = JSON.stringify(payloadObj);
  const signature = signTestWebhook(rawPayload);

  const result = processPaymentWebhook({
    eventId,
    provider: 'test_gateway',
    eventType: 'payment.succeeded',
    orderId: order.id,
    gatewayPaymentId: paymentId,
    expectedAmountMinor: amountToMinorUnits(order.total_amount),
    expectedSessionId: sessionId,
    rawPayload,
  });

  res.json({
    paid: true,
    simulatedBrowserClose: Boolean(body.simulate_browser_close),
    webhookEventId: eventId,
    webhookSignature: signature,
    result,
  });
});

webhookRouter.post('/payment', (req, res) => {
  const rawBody = req.rawBody ? req.rawBody.toString() : JSON.stringify(req.body);
  const stripeSig = req.headers['stripe-signature'];

  if (stripeSig) {
    if (!stripe || !STRIPE_WEBHOOK_SECRET) {
      throw new HttpError(400, 'Stripe webhooks are not configured');
    }

    let event;
    try {
      event = stripe.webhooks.constructEvent(req.rawBody || rawBody, stripeSig, STRIPE_WEBHOOK_SECRET);
    } catch {
      throw new HttpError(400, 'Invalid Stripe webhook signature');
    }

    const session = event.type.startsWith('checkout.session.') ? event.data.object : null;
    const orderId = session ? Number.parseInt(session.metadata?.order_id, 10) : Number.NaN;

    if (event.type === 'checkout.session.expired' && Number.isInteger(orderId)) {
      const result = failOrderReservation(orderId);
      return res.json({ received: true, ...result });
    }

    if (event.type !== 'checkout.session.completed') {
      return res.json({ received: true, ignored: true });
    }

    if (!Number.isInteger(orderId) || !Number.isInteger(session.amount_total)) {
      throw new HttpError(400, 'Invalid Stripe checkout session payload');
    }
    if (session.payment_status !== 'paid') {
      return res.json({ received: true, ignored: true });
    }
    if ((session.currency || '').toLowerCase() !== 'inr') {
      throw new HttpError(400, 'Unexpected payment currency');
    }

    const result = processPaymentWebhook({
      eventId: event.id,
      provider: 'stripe',
      eventType: event.type,
      orderId,
      gatewayPaymentId: session.payment_intent || session.id,
      expectedAmountMinor: session.amount_total,
      expectedSessionId: session.id,
      rawPayload: rawBody,
    });

    if (result.amountMismatch || result.sessionMismatch) {
      throw new HttpError(400, 'Payment details do not match the order');
    }
    return res.json({ received: true, ...result });
  }

  if (!TEST_GATEWAY_ENABLED) {
    throw new HttpError(401, 'Invalid webhook signature');
  }

  const testSig = req.headers['x-webhook-signature'];
  const expectedSig = signTestWebhook(rawBody);
  const received = Buffer.from(typeof testSig === 'string' ? testSig : '');
  const expected = Buffer.from(expectedSig);
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    throw new HttpError(401, 'Invalid webhook signature');
  }

  let parsed;
  try {
    parsed = typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(rawBody);
  } catch {
    throw new HttpError(400, 'Invalid JSON payload');
  }

  if (parsed.type === 'payment.succeeded' && parsed.data?.order_id) {
    const expectedAmountMinor = amountToMinorUnits(parsed.data.amount);
    const orderId = Number.parseInt(parsed.data.order_id, 10);
    if (expectedAmountMinor === null || !Number.isInteger(orderId)) {
      throw new HttpError(400, 'Invalid webhook payload');
    }

    const result = processPaymentWebhook({
      eventId: parsed.id,
      provider: 'test_gateway',
      eventType: parsed.type,
      orderId,
      gatewayPaymentId: parsed.data.payment_id,
      expectedAmountMinor,
      expectedSessionId: parsed.data.session_id,
      rawPayload: rawBody,
    });

    if (result.amountMismatch || result.sessionMismatch) {
      throw new HttpError(400, 'Payment details do not match the order');
    }
    return res.json({ received: true, ...result });
  }

  return res.json({ received: true, ignored: true });
});

module.exports = { paymentRouter, webhookRouter, signTestWebhook, processPaymentWebhook, refundPaidOrder };
