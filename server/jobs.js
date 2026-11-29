const db = require('./db');

function failOrderReservation(orderId) {
  const tx = db.transaction(() => {
    const order = db
      .prepare(
        `SELECT id, status, payment_status
         FROM orders
         WHERE id = ? AND payment_method = 'ONLINE' AND status = 'Pending' AND payment_status = 'UNPAID'`
      )
      .get(orderId);

    if (!order) {
      return { updated: false };
    }

    const items = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?').all(orderId);
    const restoreStmt = db.prepare("UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?");
    for (const item of items) {
      restoreStmt.run(item.quantity, item.product_id);
    }

    db.prepare(
      `UPDATE orders
       SET status = 'Cancelled', payment_status = 'FAILED', reserved_until = NULL, updated_at = datetime('now')
       WHERE id = ?`
    ).run(orderId);

    return { updated: true };
  });

  return tx.immediate();
}

function releaseExpiredReservations() {
  const tx = db.transaction(() => {
    const expiredOrders = db
      .prepare(
        `SELECT id
         FROM orders
         WHERE payment_method = 'ONLINE'
           AND status = 'Pending'
           AND payment_status = 'UNPAID'
           AND reserved_until IS NOT NULL
           AND reserved_until <= datetime('now')`
      )
      .all();

    const restoreStmt = db.prepare("UPDATE products SET stock = stock + ?, updated_at = datetime('now') WHERE id = ?");
    const itemsStmt = db.prepare('SELECT product_id, quantity FROM order_items WHERE order_id = ?');
    const cancelStmt = db.prepare(
      `UPDATE orders
       SET status = 'Cancelled', payment_status = 'FAILED', reserved_until = NULL, updated_at = datetime('now')
       WHERE id = ?`
    );

    for (const order of expiredOrders) {
      for (const item of itemsStmt.all(order.id)) {
        restoreStmt.run(item.quantity, item.product_id);
      }
      cancelStmt.run(order.id);
    }

    return expiredOrders.length;
  });

  return tx.immediate();
}

module.exports = { failOrderReservation, releaseExpiredReservations };
