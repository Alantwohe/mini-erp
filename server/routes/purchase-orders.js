const express = require('express');
const { v4: uuid } = require('uuid');
const { getDB, nextSequence } = require('../db');
const { authMiddleware } = require('../auth');

const router = express.Router();
router.use(authMiddleware);

router.get('/', (req, res) => {
  const db = getDB();
  res.json(db.prepare(`
    SELECT po.*, s.name as supplier_name FROM purchase_orders po
    LEFT JOIN suppliers s ON po.supplier_id = s.id
    WHERE po.tenant_id = ? ORDER BY po.created_at DESC
  `).all(req.user.tenantId));
});

router.get('/:id', (req, res) => {
  const db = getDB();
  const order = db.prepare(`
    SELECT po.*, s.name as supplier_name FROM purchase_orders po
    LEFT JOIN suppliers s ON po.supplier_id = s.id
    WHERE po.id = ? AND po.tenant_id = ?
  `).get(req.params.id, req.user.tenantId);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const items = db.prepare('SELECT * FROM purchase_order_items WHERE purchase_order_id = ?').all(req.params.id);
  res.json({ ...order, items });
});

router.post('/', (req, res) => {
  const { supplier_id, order_date, expected_date, notes, items } = req.body;
  if (!supplier_id || !order_date) return res.status(400).json({ error: 'supplier_id and order_date are required' });

  const db = getDB();
  const id = uuid();
  const poNumber = nextSequence(req.user.tenantId, 'PO', 'PO');

  let subtotal = 0, taxAmount = 0;
  const orderItems = (items || []).map(item => {
    const lineTotal = (item.quantity || 1) * (item.unit_price || 0);
    const lineTax = lineTotal * ((item.tax_rate || 0) / 100);
    subtotal += lineTotal; taxAmount += lineTax;
    return { ...item, line_total: lineTotal, id: uuid() };
  });
  const total = subtotal + taxAmount;

  db.prepare(`INSERT INTO purchase_orders(id,tenant_id,po_number,supplier_id,order_date,expected_date,subtotal,tax_amount,total,notes) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(id, req.user.tenantId, poNumber, supplier_id, order_date, expected_date || '', subtotal, taxAmount, total, notes || '');

  for (const item of orderItems) {
    db.prepare(`INSERT INTO purchase_order_items(id,purchase_order_id,product_id,product_name,quantity,unit_price,tax_rate,line_total) VALUES(?,?,?,?,?,?,?,?)`)
      .run(item.id, id, item.product_id || null, item.product_name || '', item.quantity || 1, item.unit_price || 0, item.tax_rate || 0, item.line_total);
  }

  res.status(201).json({ id, po_number: poNumber, total });
});

router.patch('/:id/status', (req, res) => {
  const { status } = req.body;
  const valid = ['draft', 'confirmed', 'received', 'invoiced', 'cancelled'];
  if (!valid.includes(status)) return res.status(400).json({ error: `Status must be one of: ${valid.join(', ')}` });
  getDB().prepare('UPDATE purchase_orders SET status = ? WHERE id = ? AND tenant_id = ?').run(status, req.params.id, req.user.tenantId);
  res.json({ message: 'Status updated' });
});

router.delete('/:id', (req, res) => {
  const db = getDB();
  db.prepare('DELETE FROM purchase_order_items WHERE purchase_order_id = ?').run(req.params.id);
  db.prepare("DELETE FROM purchase_orders WHERE id = ? AND tenant_id = ? AND status = 'draft'").run(req.params.id, req.user.tenantId);
  res.json({ message: 'Deleted' });
});

module.exports = router;
