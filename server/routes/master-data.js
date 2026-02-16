const express = require('express');
const { v4: uuid } = require('uuid');
const { getDB } = require('../db');
const { authMiddleware } = require('../auth');

const router = express.Router();
router.use(authMiddleware);

// ── CUSTOMERS ────────────────────────────────────────────────────
router.get('/customers', (req, res) => {
  const db = getDB();
  res.json(db.prepare('SELECT * FROM customers WHERE tenant_id = ? ORDER BY name').all(req.user.tenantId));
});

router.get('/customers/:id', (req, res) => {
  const db = getDB();
  const row = db.prepare('SELECT * FROM customers WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(row);
});

router.post('/customers', (req, res) => {
  const { name, email, phone, address, tax_id, payment_terms } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const db = getDB();
  const id = uuid();
  db.prepare('INSERT INTO customers(id,tenant_id,name,email,phone,address,tax_id,payment_terms) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, req.user.tenantId, name, email||'', phone||'', address||'', tax_id||'', payment_terms||30);
  res.status(201).json({ id, name });
});

router.put('/customers/:id', (req, res) => {
  const { name, email, phone, address, tax_id, payment_terms } = req.body;
  const db = getDB();
  const fields = []; const params = [];
  if (name !== undefined) { fields.push('name=?'); params.push(name); }
  if (email !== undefined) { fields.push('email=?'); params.push(email); }
  if (phone !== undefined) { fields.push('phone=?'); params.push(phone); }
  if (address !== undefined) { fields.push('address=?'); params.push(address); }
  if (tax_id !== undefined) { fields.push('tax_id=?'); params.push(tax_id); }
  if (payment_terms !== undefined) { fields.push('payment_terms=?'); params.push(payment_terms); }
  if (fields.length === 0) return res.json({ message: 'Nothing to update' });
  params.push(req.params.id, req.user.tenantId);
  const result = db.prepare(`UPDATE customers SET ${fields.join(',')} WHERE id=? AND tenant_id=?`).run(...params);
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ message: 'Updated' });
});

router.delete('/customers/:id', (req, res) => {
  getDB().prepare('DELETE FROM customers WHERE id=? AND tenant_id=?').run(req.params.id, req.user.tenantId);
  res.json({ message: 'Deleted' });
});

// ── SUPPLIERS ────────────────────────────────────────────────────
router.get('/suppliers', (req, res) => {
  res.json(getDB().prepare('SELECT * FROM suppliers WHERE tenant_id = ? ORDER BY name').all(req.user.tenantId));
});

router.get('/suppliers/:id', (req, res) => {
  const row = getDB().prepare('SELECT * FROM suppliers WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(row);
});

router.post('/suppliers', (req, res) => {
  const { name, email, phone, address, tax_id, payment_terms } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const id = uuid();
  getDB().prepare('INSERT INTO suppliers(id,tenant_id,name,email,phone,address,tax_id,payment_terms) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, req.user.tenantId, name, email||'', phone||'', address||'', tax_id||'', payment_terms||30);
  res.status(201).json({ id, name });
});

router.put('/suppliers/:id', (req, res) => {
  const { name, email, phone, address, tax_id, payment_terms } = req.body;
  const db = getDB();
  const fields = []; const params = [];
  if (name !== undefined) { fields.push('name=?'); params.push(name); }
  if (email !== undefined) { fields.push('email=?'); params.push(email); }
  if (phone !== undefined) { fields.push('phone=?'); params.push(phone); }
  if (address !== undefined) { fields.push('address=?'); params.push(address); }
  if (tax_id !== undefined) { fields.push('tax_id=?'); params.push(tax_id); }
  if (payment_terms !== undefined) { fields.push('payment_terms=?'); params.push(payment_terms); }
  if (fields.length === 0) return res.json({ message: 'Nothing to update' });
  params.push(req.params.id, req.user.tenantId);
  db.prepare(`UPDATE suppliers SET ${fields.join(',')} WHERE id=? AND tenant_id=?`).run(...params);
  res.json({ message: 'Updated' });
});

router.delete('/suppliers/:id', (req, res) => {
  getDB().prepare('DELETE FROM suppliers WHERE id=? AND tenant_id=?').run(req.params.id, req.user.tenantId);
  res.json({ message: 'Deleted' });
});

// ── PRODUCTS ─────────────────────────────────────────────────────
router.get('/products', (req, res) => {
  res.json(getDB().prepare('SELECT * FROM products WHERE tenant_id = ? ORDER BY name').all(req.user.tenantId));
});

router.post('/products', (req, res) => {
  const { sku, name, description, unit_price, cost_price, uom } = req.body;
  if (!name) return res.status(400).json({ error: 'Name is required' });
  const id = uuid();
  getDB().prepare('INSERT INTO products(id,tenant_id,sku,name,description,unit_price,cost_price,uom) VALUES(?,?,?,?,?,?,?,?)')
    .run(id, req.user.tenantId, sku||'', name, description||'', unit_price||0, cost_price||0, uom||'EA');
  res.status(201).json({ id, name });
});

router.put('/products/:id', (req, res) => {
  const { sku, name, description, unit_price, cost_price, uom } = req.body;
  const db = getDB();
  const fields = []; const params = [];
  if (sku !== undefined) { fields.push('sku=?'); params.push(sku); }
  if (name !== undefined) { fields.push('name=?'); params.push(name); }
  if (description !== undefined) { fields.push('description=?'); params.push(description); }
  if (unit_price !== undefined) { fields.push('unit_price=?'); params.push(unit_price); }
  if (cost_price !== undefined) { fields.push('cost_price=?'); params.push(cost_price); }
  if (uom !== undefined) { fields.push('uom=?'); params.push(uom); }
  if (fields.length === 0) return res.json({ message: 'Nothing to update' });
  params.push(req.params.id, req.user.tenantId);
  db.prepare(`UPDATE products SET ${fields.join(',')} WHERE id=? AND tenant_id=?`).run(...params);
  res.json({ message: 'Updated' });
});

router.delete('/products/:id', (req, res) => {
  getDB().prepare('DELETE FROM products WHERE id=? AND tenant_id=?').run(req.params.id, req.user.tenantId);
  res.json({ message: 'Deleted' });
});

// ── GL ACCOUNTS ──────────────────────────────────────────────────
router.get('/gl-accounts', (req, res) => {
  res.json(getDB().prepare('SELECT * FROM gl_accounts WHERE tenant_id = ? ORDER BY account_code').all(req.user.tenantId));
});

router.post('/gl-accounts', (req, res) => {
  const { account_code, name, type } = req.body;
  if (!account_code || !name || !type) return res.status(400).json({ error: 'account_code, name, type required' });
  const id = uuid();
  try {
    getDB().prepare('INSERT INTO gl_accounts(id,tenant_id,account_code,name,type) VALUES(?,?,?,?,?)')
      .run(id, req.user.tenantId, account_code, name, type);
    res.status(201).json({ id, account_code, name, type });
  } catch (err) {
    res.status(409).json({ error: 'Account code already exists' });
  }
});

module.exports = router;
