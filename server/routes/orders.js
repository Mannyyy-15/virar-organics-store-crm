const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../http-error');
const { refundPaidOrder } = require('../routes/payments');
const {
  readBody,
  readInteger,
  readString,
  readPhone,
  readPincode,
  readOneOf,
} = require('../validation');

const customerRouter = express.Router();
const adminRouter = express.Router();

function generateOrderNumber() {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const randPart = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `VO-${datePart}-${randPart}`;
}

function sqliteDateTime(date) {
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

customerRouter.use(requireAuth);

customerRouter.post('/', (req, res) => {
  const body = readBody(req);
  const rawItems = body.items;

  if (!Array.isArray(rawItems) || rawItems.length === 0 || rawItems.length > 100) {
    throw new HttpError(400, 'Cart must contain between 1 and 100 items');
  }

  const customerName = readString(body.customer_name, 'Customer name', { maxLength: 100 });
  const customerPhone = readPhone(body.customer_phone);
  const shippingAddress = readString(body.shipping_address, 'Shipping address', { maxLength: 500 });
  const city = readString(body.city, 'City', { maxLength: 100 });
  const pincode = readPincode(body.pincode);
  const paymentMethod = readOneOf(body.payment_method, ['ONLINE', 'COD'], 'Payment method');

  const mergedMap = new Map();
  for (const item of rawItems) {
    const productId = readInteger(item?.product_id, 'product_id', { min: 1 });
    const quantity = readInteger(item?.quantity, 'quantity', { min: 1, max: 1000 });
    const nextQuantity = (mergedMap.get(productId) || 0) + quantity;
    if (nextQuantity > 1000) {
      throw new HttpError(400, 'Quantity per product cannot exceed 1000');
    }
    mergedMap.set(productId, nextQuantity);
  }

  const createOrderTx = db.transaction(() => {
    const lineItems = [];
    let totalMinor = 0;

    const getProductStmt = db.prepare('SELECT id, name, price, stock, is_active FROM products WHERE id = ?');
    const decrementStockStmt = db.prepare(
      `UPDATE products
       SET stock = stock - ?, updated_at = datetime('now')
       WHERE id = ? AND is_active = 1 AND stock >= ?`
    );

    const sortedEntries = [...mergedMap.entries()].sort((a, b) => a[0] - b[0]);

    for (const [productId, quantity] of sortedEntries) {
      const product = getProductStmt.get(productId);
      if (!product || !product.is_active) {
        throw new HttpError(404, `Product #${productId} is no longer available`);
      }

      const updateResult = decrementStockStmt.run(quantity, productId, quantity);
      if (updateResult.changes === 0) {
        throw new HttpError(
          409,
          `Sorry, "${product.name}" only has ${product.stock} unit(s) left in stock.`
        );
      }

      const unitPriceMinor = Math.round(Number(product.price) * 100);
      const subtotalMinor = unitPriceMinor * quantity;
      totalMinor += subtotalMinor;
      lineItems.push({
        product_id: product.id,
        product_name: product.name,
        unit_price: product.price,
        quantity,
        subtotal: subtotalMinor / 100,
      });
    }

    const orderNumber = generateOrderNumber();
    const reservedUntil =
      paymentMethod === 'ONLINE' ? sqliteDateTime(new Date(Date.now() + 30 * 60 * 1000)) : null;

    const orderInsert = db
      .prepare(
        `INSERT INTO orders (
          order_number, user_id, customer_name, customer_phone,
          shipping_address, city, pincode, payment_method,
          payment_status, status, total_amount, reserved_until
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'UNPAID', 'Pending', ?, ?)`
      )
      .run(
        orderNumber,
        req.user.id,
        customerName,
        customerPhone,
        shippingAddress,
        city,
        pincode,
        paymentMethod,
        totalMinor / 100,
        reservedUntil
      );

    const orderId = orderInsert.lastInsertRowid;
    const itemInsertStmt = db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal)
       VALUES (?, ?, ?, ?, ?, ?)`
    );

    for (const li of lineItems) {
      itemInsertStmt.run(orderId, li.product_id, li.product_name, li.unit_price, li.quantity, li.subtotal);
    }

    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    return { order, items: lineItems };
  });

  try {
    const created = createOrderTx.immediate();
    res.status(201).json(created);
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('Order creation error:', err);
    res.status(500).json({ error: 'Failed to place order' });
  }
});

customerRouter.get('/my', (req, res) => {
  const orders = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC, id DESC')
    .all(req.user.id);

  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ?');
  const enriched = orders.map((order) => ({
    ...order,
    items: itemsStmt.all(order.id),
  }));

  res.json({ orders: enriched });
});

customerRouter.get('/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!order) {
    throw new HttpError(404, 'Order not found');
  }
  const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
  res.json({ order: { ...order, items } });
});

adminRouter.use(requireAuth, requireRole('ADMIN'));

adminRouter.get('/', (req, res) => {
  const { status } = req.query;
  let query = `
    SELECT o.*, u.email AS user_email
    FROM orders o
    LEFT JOIN users u ON o.user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (status && status !== 'All') {
    query += ' AND o.status = ?';
    params.push(status);
  }

  query += ' ORDER BY o.created_at DESC, o.id DESC';
  const orders = db.prepare(query).all(...params);
  const itemsStmt = db.prepare('SELECT * FROM order_items WHERE order_id = ?');

  res.json({
    orders: orders.map((o) => ({
      ...o,
      items: itemsStmt.all(o.id),
    })),
  });
});

const VALID_ORDER_STATUSES = ['Pending', 'Paid', 'Shipped', 'Delivered', 'Cancelled'];

adminRouter.patch('/:id/status', async (req, res) => {
  const body = readBody(req);
  const status = readOneOf(body.status, VALID_ORDER_STATUSES, 'Status');

  const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!existing) {
    throw new HttpError(404, 'Order not found');
  }
  if (existing.status === 'Cancelled' && status !== 'Cancelled') {
    throw new HttpError(400, 'Cannot reopen a cancelled order whose stock has already been returned');
  }
  if (status === 'Cancelled' && ['Shipped', 'Delivered'].includes(existing.status)) {
    throw new HttpError(409, 'Shipped and delivered orders cannot be cancelled');
  }

  let refundId = null;
  if (status === 'Cancelled' && existing.status !== 'Cancelled' && existing.payment_status === 'PAID') {
    try {
      refundId = await refundPaidOrder(existing);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, 'Payment refund could not be completed; order was not cancelled');
    }
  }

  const updateTx = db.transaction(() => {
    const current = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
    if (!current) {
      throw new HttpError(404, 'Order not found');
    }
    if (current.status === 'Cancelled' && status !== 'Cancelled') {
      throw new HttpError(400, 'Cannot reopen a cancelled order whose stock has already been returned');
    }

    if (status === 'Cancelled' && current.status !== 'Cancelled') {
      const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(current.id);
      const restoreStmt = db.prepare(
        "UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?"
      );
      for (const item of items) {
        restoreStmt.run(item.quantity, item.product_id);
      }
    }

    let nextPaymentStatus = current.payment_status;
    let nextPaidAt = current.paid_at;
    if (status === 'Paid' || status === 'Delivered') {
      nextPaymentStatus = 'PAID';
      if (!nextPaidAt) {
        nextPaidAt = sqliteDateTime(new Date());
      }
    } else if (status === 'Cancelled' && current.payment_status === 'PAID') {
      nextPaymentStatus = 'REFUNDED';
    }

    db.prepare(
      `UPDATE orders
       SET status = ?,
           payment_status = ?,
           paid_at = ?,
           refund_id = COALESCE(refund_id, ?),
           reserved_until = CASE WHEN ? = 'Cancelled' THEN NULL ELSE reserved_until END,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(status, nextPaymentStatus, nextPaidAt, refundId, status, current.id);

    const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(current.id);
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(current.id);
    return { ...updated, items };
  });

  const order = updateTx.immediate();
  res.json({ order });
});

module.exports = { customerRouter, adminRouter };
