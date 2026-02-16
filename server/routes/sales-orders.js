const express = require('express');
const { v4: uuid } = require('uuid');
const { getDB, nextSequence } = require('../db');
const { authMiddleware } = require('../auth');

const router = express.Router();
router.use(authMiddleware);

router.get('/', (req, res) => {
  const db = getDB();
  res.json(db.prepare(`
    SELECT so.*, c.name as customer_name FROM sales_orders so
    LEFT JOIN customers c ON so.customer_id = c.id
    WHERE so.tenant_id = ? ORDER BY so.created_at DESC
  `).all(req.user.tenantId));
});

router.get('/:id', (req, res) => {
  const db = getDB();
  const order = db.prepare(`
    SELECT so.*, c.name as customer_name FROM sales_orders so
    LEFT JOIN customers c ON so.customer_id = c.id
    WHERE so.id = ? AND so.tenant_id = ?
  `).get(req.params.id, req.user.tenantId);
  if (!order) return res.status(404).json({ error: 'Not found' });
  const items = db.prepare('SELECT * FROM sales_order_items WHERE sales_order_id = ?').all(req.params.id);
  res.json({ ...order, items });
});

router.post('/', (req, res) => {
  const { customer_id, order_date, delivery_date, notes, items } = req.body;
  if (!customer_id || !order_date) return res.status(400).json({ error: 'customer_id and order_date are required' });

  const db = getDB();
  const id = uuid();
  const orderNumber = nextSequence(req.user.tenantId, 'SO', 'SO');

  let subtotal = 0, taxAmount = 0;
  const orderItems = (items || []).map(item => {
    const lineTotal = (item.quantity || 1) * (item.unit_price || 0);
    const lineTax = lineTotal * ((item.tax_rate || 0) / 100);
    subtotal += lineTotal; taxAmount += lineTax;
    return { ...item, line_total: lineTotal, id: uuid() };
  });
  const total = subtotal + taxAmount;

  db.prepare(`INSERT INTO sales_orders(id,tenant_id,order_number,customer_id,order_date,delivery_date,subtotal,tax_amount,total,notes) VALUES(?,?,?,?,?,?,?,?,?,?)`)
    .run(id, req.user.tenantId, orderNumber, customer_id, order_date, delivery_date || '', subtotal, taxAmount, total, notes || '');

  for (const item of orderItems) {
    db.prepare(`INSERT INTO sales_order_items(id,sales_order_id,product_id,product_name,quantity,unit_price,tax_rate,line_total) VALUES(?,?,?,?,?,?,?,?)`)
      .run(item.id, id, item.product_id || null, item.product_name || '', item.quantity || 1, item.unit_price || 0, item.tax_rate || 0, item.line_total);
  }

  res.status(201).json({ id, order_number: orderNumber, total });
});

router.patch('/:id/status', (req, res) => {
  const { status } = req.body;
  const valid = ['draft', 'confirmed', 'delivered', 'invoiced', 'cancelled'];
  if (!valid.includes(status)) return res.status(400).json({ error: `Status must be one of: ${valid.join(', ')}` });

  const db = getDB();
  const tenantId = req.user.tenantId;

  // Load the sales order with customer info
  const order = db.prepare(`
    SELECT so.*, c.name as customer_name, c.payment_terms
    FROM sales_orders so
    LEFT JOIN customers c ON so.customer_id = c.id
    WHERE so.id = ? AND so.tenant_id = ?
  `).get(req.params.id, tenantId);

  if (!order) return res.status(404).json({ error: 'Order not found' });

  // ── DELIVERED: auto-create invoice + post AR/Revenue + post COGS/Inventory ──
  if (status === 'delivered') {
    const items = db.prepare('SELECT * FROM sales_order_items WHERE sales_order_id = ?').all(req.params.id);
    const today = new Date().toISOString().split('T')[0];
    const paymentDays = order.payment_terms || 30;
    const dueDate = new Date(Date.now() + paymentDays * 86400000).toISOString().split('T')[0];

    // ── 1. Create outbound invoice ──────────────────────────────
    const invId = uuid();
    const invNumber = nextSequence(tenantId, 'INV', 'INV');

    db.prepare(`
      INSERT INTO invoices(id, tenant_id, invoice_number, direction, partner_type, partner_id,
        partner_name, invoice_date, due_date, subtotal, tax_amount, total, status, source_order_id)
      VALUES(?,?,?,'outbound','customer',?,?,?,?,?,?,?,'sent',?)
    `).run(
      invId, tenantId, invNumber, order.customer_id, order.customer_name || '',
      today, dueDate, order.subtotal, order.tax_amount, order.total, req.params.id
    );

    // ── 2. Journal Entry: Debit AR, Credit Revenue (+ Tax) ─────
    const jeId = uuid();
    const jeNumber = nextSequence(tenantId, 'JE', 'JE');

    const arAccount  = db.prepare("SELECT id, account_code, name FROM gl_accounts WHERE tenant_id=? AND account_code='1200'").get(tenantId);
    const revAccount = db.prepare("SELECT id, account_code, name FROM gl_accounts WHERE tenant_id=? AND account_code='4000'").get(tenantId);
    const taxAccount = db.prepare("SELECT id, account_code, name FROM gl_accounts WHERE tenant_id=? AND account_code='2200'").get(tenantId);

    if (arAccount && revAccount) {
      db.prepare(`INSERT INTO journal_entries(id, tenant_id, entry_number, entry_date, description, source_type, source_id, posted)
        VALUES(?,?,?,?,?,?,?,1)`)
        .run(jeId, tenantId, jeNumber, today,
          `Sales Invoice ${invNumber} from ${order.order_number} — ${order.customer_name || ''}`,
          'sales_invoice', invId);

      // Debit: Accounts Receivable (full total incl. tax)
      db.prepare(`INSERT INTO journal_lines(id, journal_entry_id, gl_account_id, account_code, account_name, debit, credit, description)
        VALUES(?,?,?,?,?,?,?,?)`)
        .run(uuid(), jeId, arAccount.id, arAccount.account_code, arAccount.name,
          order.total, 0, `AR — ${invNumber}`);

      // Credit: Sales Revenue (subtotal excl. tax)
      db.prepare(`INSERT INTO journal_lines(id, journal_entry_id, gl_account_id, account_code, account_name, debit, credit, description)
        VALUES(?,?,?,?,?,?,?,?)`)
        .run(uuid(), jeId, revAccount.id, revAccount.account_code, revAccount.name,
          0, order.subtotal, `Revenue — ${invNumber}`);

      // Credit: Tax Payable (if any)
      if (taxAccount && order.tax_amount > 0) {
        db.prepare(`INSERT INTO journal_lines(id, journal_entry_id, gl_account_id, account_code, account_name, debit, credit, description)
          VALUES(?,?,?,?,?,?,?,?)`)
          .run(uuid(), jeId, taxAccount.id, taxAccount.account_code, taxAccount.name,
            0, order.tax_amount, `Tax — ${invNumber}`);
      }

      // Link journal entry to invoice
      db.prepare('UPDATE invoices SET journal_entry_id=? WHERE id=?').run(jeId, invId);
    }

    // ── 3. Journal Entry: Debit COGS, Credit Inventory (goods issue) ──
    const cogsAccount = db.prepare("SELECT id, account_code, name FROM gl_accounts WHERE tenant_id=? AND account_code='5000'").get(tenantId);
    const invtAccount = db.prepare("SELECT id, account_code, name FROM gl_accounts WHERE tenant_id=? AND account_code='1300'").get(tenantId);

    // Calculate total cost from product cost_price
    let totalCost = 0;
    for (const item of items) {
      if (item.product_id) {
        const product = db.prepare('SELECT cost_price FROM products WHERE id = ?').get(item.product_id);
        if (product) {
          totalCost += (product.cost_price || 0) * (item.quantity || 1);

          // Reduce stock quantity
          db.prepare('UPDATE products SET stock_quantity = stock_quantity - ? WHERE id = ?')
            .run(item.quantity || 1, item.product_id);
        }
      }
    }

    if (cogsAccount && invtAccount && totalCost > 0) {
      const giJeId = uuid();
      const giJeNumber = nextSequence(tenantId, 'JE', 'JE');

      db.prepare(`INSERT INTO journal_entries(id, tenant_id, entry_number, entry_date, description, source_type, source_id, posted)
        VALUES(?,?,?,?,?,?,?,1)`)
        .run(giJeId, tenantId, giJeNumber, today,
          `Goods Issue for ${order.order_number} — ${order.customer_name || ''}`,
          'goods_issue', req.params.id);

      // Debit: COGS
      db.prepare(`INSERT INTO journal_lines(id, journal_entry_id, gl_account_id, account_code, account_name, debit, credit, description)
        VALUES(?,?,?,?,?,?,?,?)`)
        .run(uuid(), giJeId, cogsAccount.id, cogsAccount.account_code, cogsAccount.name,
          totalCost, 0, `COGS — ${order.order_number}`);

      // Credit: Inventory
      db.prepare(`INSERT INTO journal_lines(id, journal_entry_id, gl_account_id, account_code, account_name, debit, credit, description)
        VALUES(?,?,?,?,?,?,?,?)`)
        .run(uuid(), giJeId, invtAccount.id, invtAccount.account_code, invtAccount.name,
          0, totalCost, `Inventory reduction — ${order.order_number}`);
    }

    // ── 4. Update sales order status to invoiced ────────────────
    db.prepare('UPDATE sales_orders SET status = ? WHERE id = ? AND tenant_id = ?')
      .run('invoiced', req.params.id, tenantId);

    return res.json({
      message: 'Order delivered, invoice created, and accounting posted',
      invoice_number: invNumber,
      invoice_id: invId,
      journal_entries: totalCost > 0 ? 2 : 1,
    });
  }

  // ── All other status changes (confirm, cancel) ────────────────
  db.prepare('UPDATE sales_orders SET status = ? WHERE id = ? AND tenant_id = ?')
    .run(status, req.params.id, tenantId);
  res.json({ message: 'Status updated' });
});

router.delete('/:id', (req, res) => {
  const db = getDB();
  db.prepare('DELETE FROM sales_order_items WHERE sales_order_id = ?').run(req.params.id);
  db.prepare("DELETE FROM sales_orders WHERE id = ? AND tenant_id = ? AND status = 'draft'").run(req.params.id, req.user.tenantId);
  res.json({ message: 'Deleted' });
});

module.exports = router;
