const express = require('express');
const db = require('../db');
const { requireAuth, requireRole } = require('../middleware/auth');
const { HttpError } = require('../http-error');
const { readBody, readString, readNumber, readInteger } = require('../validation');

const publicRouter = express.Router();
const adminRouter = express.Router();

function slugify(text) {
  return text
    .toString()
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function queryString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

publicRouter.get('/categories', (_req, res) => {
  const rows = db
    .prepare('SELECT DISTINCT category FROM products WHERE is_active = 1 ORDER BY category ASC')
    .all();
  res.json({ categories: rows.map((r) => r.category) });
});

publicRouter.get('/', (req, res) => {
  const category = queryString(req.query.category);
  const search = queryString(req.query.search);
  let query = 'SELECT * FROM products WHERE is_active = 1';
  const params = [];

  if (category && category !== 'All') {
    query += ' AND category = ?';
    params.push(category);
  }
  if (search) {
    query += ' AND (name LIKE ? OR description LIKE ? OR category LIKE ?)';
    const term = `%${search}%`;
    params.push(term, term, term);
  }

  query += ' ORDER BY id DESC';
  const products = db.prepare(query).all(...params);
  res.json({ products });
});

publicRouter.get('/:id', (req, res) => {
  const product = db
    .prepare('SELECT * FROM products WHERE id = ? AND is_active = 1')
    .get(req.params.id);
  if (!product) {
    throw new HttpError(404, 'Product not found');
  }
  res.json({ product });
});

adminRouter.use(requireAuth, requireRole('ADMIN'));

adminRouter.get('/', (_req, res) => {
  const products = db.prepare('SELECT * FROM products ORDER BY id DESC').all();
  res.json({ products });
});

adminRouter.post('/', (req, res) => {
  const body = readBody(req);
  const name = readString(body.name, 'Name', { maxLength: 150 });
  const category = readString(body.category, 'Category', { maxLength: 100 });
  const description = readString(body.description, 'Description', { maxLength: 2000 });
  const price = readNumber(body.price, 'Price', { min: 0, max: 10000000 });
  const stock = readInteger(body.stock, 'Stock', { min: 0, max: 1000000 });
  const unit = body.unit ? readString(body.unit, 'Unit', { maxLength: 50 }) : '500g';
  const imageUrl = body.image_url ? readString(body.image_url, 'Image URL', { maxLength: 500 }) : null;

  const baseSlug = slugify(name) || 'product';
  const slug = `${baseSlug}-${Date.now().toString(36)}`;
  const result = db
    .prepare(
      `INSERT INTO products (name, slug, category, description, price, unit, stock, image_url)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(name, slug, category, description, price, unit, stock, imageUrl);

  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({ product });
});

adminRouter.put('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!existing) {
    throw new HttpError(404, 'Product not found');
  }

  const body = readBody(req);
  const name = body.name !== undefined ? readString(body.name, 'Name', { maxLength: 150 }) : existing.name;
  const category =
    body.category !== undefined ? readString(body.category, 'Category', { maxLength: 100 }) : existing.category;
  const description =
    body.description !== undefined
      ? readString(body.description, 'Description', { maxLength: 2000 })
      : existing.description;
  const price = body.price !== undefined ? readNumber(body.price, 'Price', { min: 0, max: 10000000 }) : existing.price;
  const stock =
    body.stock !== undefined ? readInteger(body.stock, 'Stock', { min: 0, max: 1000000 }) : existing.stock;
  const unit = body.unit !== undefined ? readString(body.unit, 'Unit', { maxLength: 50 }) : existing.unit;
  const imageUrl =
    body.image_url !== undefined
      ? body.image_url
        ? readString(body.image_url, 'Image URL', { maxLength: 500 })
        : null
      : existing.image_url;
  const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;

  db.prepare(
    `UPDATE products
     SET name = ?, category = ?, description = ?, price = ?, unit = ?, stock = ?, image_url = ?, is_active = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(name, category, description, price, unit, stock, imageUrl, isActive, req.params.id);

  const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  res.json({ product: updated });
});

adminRouter.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!existing) {
    throw new HttpError(404, 'Product not found');
  }

  const orderRef = db.prepare('SELECT id FROM order_items WHERE product_id = ? LIMIT 1').get(req.params.id);
  if (orderRef) {
    db.prepare("UPDATE products SET is_active = 0, updated_at = datetime('now') WHERE id = ?").run(req.params.id);
    return res.json({ message: 'Product archived (referenced in past orders)' });
  }

  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  res.json({ message: 'Product deleted' });
});

module.exports = { publicRouter, adminRouter };
