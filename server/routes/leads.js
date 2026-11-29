const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../http-error');
const { readBody, readString, readEmail, readPhone, readInteger, readOneOf } = require('../validation');

const publicEnquiryRouter = express.Router();
const crmLeadRouter = express.Router();

publicEnquiryRouter.post('/', (req, res) => {
  const body = readBody(req);
  const name = readString(body.name, 'Name', { maxLength: 100 });
  const phone = readPhone(body.phone);
  const email = readEmail(body.email);
  const quantity = readInteger(body.quantity, 'Quantity', { min: 1, max: 100000 });
  const message = body.message ? readString(body.message, 'Message', { maxLength: 1000 }) : '';

  let resolvedProductName = body.product_name ? readString(body.product_name, 'Product', { maxLength: 150 }) : '';
  let resolvedProductId = body.product_id ? readInteger(body.product_id, 'product_id', { min: 1 }) : null;

  if (resolvedProductId) {
    const prod = db.prepare('SELECT id, name FROM products WHERE id = ?').get(resolvedProductId);
    if (prod) {
      resolvedProductName = prod.name;
    } else {
      resolvedProductId = null;
    }
  }

  if (!resolvedProductName) {
    throw new HttpError(400, 'Please select or specify a product');
  }

  const result = db
    .prepare(
      `INSERT INTO leads (name, phone, email, product_id, product_name, quantity, message, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'New')`
    )
    .run(name, phone, email, resolvedProductId, resolvedProductName, quantity, message);

  const lead = db.prepare('SELECT * FROM leads WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({
    message: 'Thank you! Your bulk order enquiry has been received. Our team will contact you shortly.',
    lead,
  });
});

crmLeadRouter.use(requireAuth, requireRole('ADMIN', 'SALES_EXECUTIVE'));

crmLeadRouter.get('/', (req, res) => {
  const { status, todayFollowUps, search } = req.query;
  let query = `
    SELECT l.*, u.name AS assigned_to_name
    FROM leads l
    LEFT JOIN users u ON l.assigned_to = u.id
    WHERE 1=1
  `;
  const params = [];

  if (typeof status === 'string' && status && status !== 'All') {
    query += ' AND l.status = ?';
    params.push(status);
  }

  if (todayFollowUps === 'true') {
    const today = new Date().toISOString().slice(0, 10);
    query += ' AND l.follow_up_date = ?';
    params.push(today);
  }

  const term = typeof search === 'string' ? search.trim() : '';
  if (term) {
    query += ' AND (l.name LIKE ? OR l.email LIKE ? OR l.phone LIKE ? OR l.product_name LIKE ?)';
    const pattern = `%${term}%`;
    params.push(pattern, pattern, pattern, pattern);
  }

  query += ' ORDER BY l.created_at DESC, l.id DESC';
  const leads = db.prepare(query).all(...params);
  res.json({ leads });
});

const VALID_LEAD_STATUSES = ['New', 'Contacted', 'Converted', 'Lost'];

crmLeadRouter.patch('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM leads WHERE id = ?').get(req.params.id);
  if (!existing) {
    throw new HttpError(404, 'Lead not found');
  }

  const body = readBody(req);
  const status =
    body.status !== undefined ? readOneOf(body.status, VALID_LEAD_STATUSES, 'Lead status') : existing.status;
  const notes =
    body.notes !== undefined
      ? body.notes
        ? readString(body.notes, 'Notes', { maxLength: 2000 })
        : ''
      : existing.notes;
  const followUpDate =
    body.follow_up_date !== undefined
      ? body.follow_up_date
        ? readString(body.follow_up_date, 'Follow-up date', { maxLength: 10 })
        : null
      : existing.follow_up_date;

  if (followUpDate && !/^\d{4}-\d{2}-\d{2}$/.test(followUpDate)) {
    throw new HttpError(400, 'Follow-up date must use YYYY-MM-DD format');
  }

  db.prepare(
    `UPDATE leads
     SET status = ?, notes = ?, follow_up_date = ?, assigned_to = COALESCE(assigned_to, ?), updated_at = datetime('now')
     WHERE id = ?`
  ).run(status, notes, followUpDate, req.user.id, req.params.id);

  const updated = db
    .prepare(
      `SELECT l.*, u.name AS assigned_to_name
       FROM leads l
       LEFT JOIN users u ON l.assigned_to = u.id
       WHERE l.id = ?`
    )
    .get(req.params.id);
  res.json({ lead: updated });
});

module.exports = { publicEnquiryRouter, crmLeadRouter };
