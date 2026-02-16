const express = require('express');
const { v4: uuid } = require('uuid');
const { getDB, nextSequence } = require('../db');
const { authMiddleware } = require('../auth');

const router = express.Router();
router.use(authMiddleware);

// ── INVOICES ─────────────────────────────────────────────────────

router.get('/invoices', (req, res) => {
  const db = getDB();
  const direction = req.query.direction;
  if (direction) {
    res.json(db.prepare('SELECT * FROM invoices WHERE tenant_id = ? AND direction = ? ORDER BY created_at DESC').all(req.user.tenantId, direction));
  } else {
    res.json(db.prepare('SELECT * FROM invoices WHERE tenant_id = ? ORDER BY created_at DESC').all(req.user.tenantId));
  }
});

router.post('/invoices/outbound', (req, res) => {
  const { customer_id, customer_name, invoice_date, due_date, items, source_order_id } = req.body;
  const db = getDB();
  const id = uuid();
  const invNumber = nextSequence(req.user.tenantId, 'INV', 'INV');

  let subtotal = 0, taxAmount = 0;
  (items || []).forEach(item => {
    const lt = (item.quantity || 1) * (item.unit_price || 0);
    subtotal += lt;
    taxAmount += lt * ((item.tax_rate || 0) / 100);
  });
  const total = subtotal + taxAmount;

  db.prepare(`INSERT INTO invoices(id,tenant_id,invoice_number,direction,partner_type,partner_id,partner_name,invoice_date,due_date,subtotal,tax_amount,total,status,source_order_id)
    VALUES(?,?,?,'outbound','customer',?,?,?,?,?,?,?,'draft',?)`)
    .run(id, req.user.tenantId, invNumber, customer_id, customer_name || '', invoice_date, due_date || '', subtotal, taxAmount, total, source_order_id || null);

  // Auto-post journal entry
  const jeId = uuid();
  const jeNumber = nextSequence(req.user.tenantId, 'JE', 'JE');
  const arAccount = db.prepare("SELECT id,account_code,name FROM gl_accounts WHERE tenant_id=? AND account_code='1200'").get(req.user.tenantId);
  const revAccount = db.prepare("SELECT id,account_code,name FROM gl_accounts WHERE tenant_id=? AND account_code='4000'").get(req.user.tenantId);
  const taxAccount = db.prepare("SELECT id,account_code,name FROM gl_accounts WHERE tenant_id=? AND account_code='2200'").get(req.user.tenantId);

  if (arAccount && revAccount) {
    db.prepare(`INSERT INTO journal_entries(id,tenant_id,entry_number,entry_date,description,source_type,source_id,posted) VALUES(?,?,?,?,?,?,?,1)`)
      .run(jeId, req.user.tenantId, jeNumber, invoice_date, `Invoice ${invNumber} - ${customer_name || ''}`, 'sales_invoice', id);

    db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)`)
      .run(uuid(), jeId, arAccount.id, arAccount.account_code, arAccount.name, total, 0, 'Accounts Receivable');

    db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)`)
      .run(uuid(), jeId, revAccount.id, revAccount.account_code, revAccount.name, 0, subtotal, 'Sales Revenue');

    if (taxAccount && taxAmount > 0) {
      db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)`)
        .run(uuid(), jeId, taxAccount.id, taxAccount.account_code, taxAccount.name, 0, taxAmount, 'Tax Payable');
    }

    db.prepare('UPDATE invoices SET journal_entry_id=? WHERE id=?').run(jeId, id);
  }

  res.status(201).json({ id, invoice_number: invNumber, total });
});

router.post('/invoices/inbound', (req, res) => {
  const { supplier_id, supplier_name, invoice_number, invoice_date, due_date, total, tax_amount, source_order_id } = req.body;
  const db = getDB();
  const id = uuid();
  const invRef = invoice_number || nextSequence(req.user.tenantId, 'VINV', 'VINV');
  const subtotal = (total || 0) - (tax_amount || 0);

  db.prepare(`INSERT INTO invoices(id,tenant_id,invoice_number,direction,partner_type,partner_id,partner_name,invoice_date,due_date,subtotal,tax_amount,total,status,source_order_id)
    VALUES(?,?,?,'inbound','supplier',?,?,?,?,?,?,?,'draft',?)`)
    .run(id, req.user.tenantId, invRef, supplier_id, supplier_name || '', invoice_date, due_date || '', subtotal, tax_amount || 0, total || 0, source_order_id || null);

  // Auto-post journal entry
  const jeId = uuid();
  const jeNumber = nextSequence(req.user.tenantId, 'JE', 'JE');
  const apAccount = db.prepare("SELECT id,account_code,name FROM gl_accounts WHERE tenant_id=? AND account_code='2000'").get(req.user.tenantId);
  const cogsAccount = db.prepare("SELECT id,account_code,name FROM gl_accounts WHERE tenant_id=? AND account_code='5000'").get(req.user.tenantId);

  if (apAccount && cogsAccount) {
    db.prepare(`INSERT INTO journal_entries(id,tenant_id,entry_number,entry_date,description,source_type,source_id,posted) VALUES(?,?,?,?,?,?,?,1)`)
      .run(jeId, req.user.tenantId, jeNumber, invoice_date, `Vendor Invoice ${invRef} - ${supplier_name || ''}`, 'purchase_invoice', id);

    db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)`)
      .run(uuid(), jeId, cogsAccount.id, cogsAccount.account_code, cogsAccount.name, total || 0, 0, 'Cost of Goods / Expense');

    db.prepare(`INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)`)
      .run(uuid(), jeId, apAccount.id, apAccount.account_code, apAccount.name, 0, total || 0, 'Accounts Payable');

    db.prepare('UPDATE invoices SET journal_entry_id=? WHERE id=?').run(jeId, id);
  }

  res.status(201).json({ id, invoice_number: invRef, total });
});

router.patch('/invoices/:id/status', (req, res) => {
  const { status, paid_amount } = req.body;
  const db = getDB();
  if (paid_amount !== undefined) {
    db.prepare('UPDATE invoices SET status=?, paid_amount=? WHERE id=? AND tenant_id=?').run(status || 'paid', paid_amount, req.params.id, req.user.tenantId);
  } else if (status) {
    db.prepare('UPDATE invoices SET status=? WHERE id=? AND tenant_id=?').run(status, req.params.id, req.user.tenantId);
  }
  res.json({ message: 'Updated' });
});

// ── JOURNAL ENTRIES ──────────────────────────────────────────────

router.get('/journal-entries', (req, res) => {
  res.json(getDB().prepare('SELECT * FROM journal_entries WHERE tenant_id = ? ORDER BY entry_date DESC, created_at DESC').all(req.user.tenantId));
});

router.get('/journal-entries/:id', (req, res) => {
  const db = getDB();
  const entry = db.prepare('SELECT * FROM journal_entries WHERE id = ? AND tenant_id = ?').get(req.params.id, req.user.tenantId);
  if (!entry) return res.status(404).json({ error: 'Not found' });
  const lines = db.prepare('SELECT * FROM journal_lines WHERE journal_entry_id = ?').all(req.params.id);
  res.json({ ...entry, lines });
});

router.post('/journal-entries', (req, res) => {
  const { entry_date, description, lines } = req.body;
  if (!entry_date || !lines || lines.length < 2) return res.status(400).json({ error: 'Need entry_date and at least 2 lines' });

  let totalDebit = 0, totalCredit = 0;
  lines.forEach(l => { totalDebit += l.debit || 0; totalCredit += l.credit || 0; });
  if (Math.abs(totalDebit - totalCredit) > 0.01) return res.status(400).json({ error: `Debits (${totalDebit}) must equal credits (${totalCredit})` });

  const db = getDB();
  const id = uuid();
  const jeNumber = nextSequence(req.user.tenantId, 'JE', 'JE');

  db.prepare('INSERT INTO journal_entries(id,tenant_id,entry_number,entry_date,description,source_type,posted) VALUES(?,?,?,?,?,?,1)')
    .run(id, req.user.tenantId, jeNumber, entry_date, description || '', 'manual');

  for (const line of lines) {
    db.prepare('INSERT INTO journal_lines(id,journal_entry_id,gl_account_id,account_code,account_name,debit,credit,description) VALUES(?,?,?,?,?,?,?,?)')
      .run(uuid(), id, line.gl_account_id, line.account_code || '', line.account_name || '', line.debit || 0, line.credit || 0, line.description || '');
  }

  res.status(201).json({ id, entry_number: jeNumber });
});

// ── REPORTS ──────────────────────────────────────────────────────

router.get('/reports/trial-balance', (req, res) => {
  res.json(getDB().prepare(`
    SELECT jl.account_code, jl.account_name, ga.type as account_type,
      SUM(jl.debit) as total_debit, SUM(jl.credit) as total_credit,
      SUM(jl.debit) - SUM(jl.credit) as balance
    FROM journal_lines jl
    JOIN journal_entries je ON jl.journal_entry_id = je.id
    LEFT JOIN gl_accounts ga ON jl.gl_account_id = ga.id
    WHERE je.tenant_id = ? AND je.posted = 1
    GROUP BY jl.gl_account_id, jl.account_code, jl.account_name
    ORDER BY jl.account_code
  `).all(req.user.tenantId));
});

router.get('/reports/accounts-receivable', (req, res) => {
  const rows = getDB().prepare(`
    SELECT id, invoice_number, partner_name, invoice_date, due_date, total, paid_amount,
      (total - paid_amount) as outstanding, status
    FROM invoices WHERE tenant_id = ? AND direction = 'outbound' AND status != 'cancelled' AND (total - paid_amount) > 0
    ORDER BY due_date
  `).all(req.user.tenantId);
  res.json({ items: rows, total_outstanding: rows.reduce((s, r) => s + r.outstanding, 0) });
});

router.get('/reports/accounts-payable', (req, res) => {
  const rows = getDB().prepare(`
    SELECT id, invoice_number, partner_name, invoice_date, due_date, total, paid_amount,
      (total - paid_amount) as outstanding, status
    FROM invoices WHERE tenant_id = ? AND direction = 'inbound' AND status != 'cancelled' AND (total - paid_amount) > 0
    ORDER BY due_date
  `).all(req.user.tenantId);
  res.json({ items: rows, total_outstanding: rows.reduce((s, r) => s + r.outstanding, 0) });
});

router.get('/reports/balance-sheet', (req, res) => {
  const rows = getDB().prepare(`
    SELECT ga.type as account_type, jl.account_code, jl.account_name,
      SUM(jl.debit) - SUM(jl.credit) as balance
    FROM journal_lines jl
    JOIN journal_entries je ON jl.journal_entry_id = je.id
    LEFT JOIN gl_accounts ga ON jl.gl_account_id = ga.id
    WHERE je.tenant_id = ? AND je.posted = 1
    GROUP BY jl.gl_account_id HAVING balance != 0
    ORDER BY ga.type, jl.account_code
  `).all(req.user.tenantId);

  const assets = rows.filter(r => r.account_type === 'asset');
  const liabilities = rows.filter(r => r.account_type === 'liability');
  const equity = rows.filter(r => r.account_type === 'equity');
  const revenue = rows.filter(r => r.account_type === 'revenue');
  const expenses = rows.filter(r => r.account_type === 'expense');
  const totalAssets = assets.reduce((s, r) => s + r.balance, 0);
  const totalLiabilities = liabilities.reduce((s, r) => s + Math.abs(r.balance), 0);
  const totalEquity = equity.reduce((s, r) => s + Math.abs(r.balance), 0);
  const netIncome = Math.abs(expenses.reduce((s, r) => s + r.balance, 0) + revenue.reduce((s, r) => s + r.balance, 0));

  res.json({
    assets: { items: assets, total: totalAssets },
    liabilities: { items: liabilities, total: totalLiabilities },
    equity: { items: equity, total: totalEquity },
    net_income: netIncome,
    balanced: Math.abs(totalAssets - (totalLiabilities + totalEquity + netIncome)) < 0.01,
  });
});

router.get('/reports/dashboard', (req, res) => {
  const db = getDB();
  const t = req.user.tenantId;
  const soCount = db.prepare("SELECT COUNT(*) as c, COALESCE(SUM(total),0) as total FROM sales_orders WHERE tenant_id=? AND status != 'cancelled'").get(t);
  const poCount = db.prepare("SELECT COUNT(*) as c, COALESCE(SUM(total),0) as total FROM purchase_orders WHERE tenant_id=? AND status != 'cancelled'").get(t);
  const ar = db.prepare("SELECT COALESCE(SUM(total - paid_amount),0) as outstanding FROM invoices WHERE tenant_id=? AND direction='outbound' AND status != 'cancelled'").get(t);
  const ap = db.prepare("SELECT COALESCE(SUM(total - paid_amount),0) as outstanding FROM invoices WHERE tenant_id=? AND direction='inbound' AND status != 'cancelled'").get(t);
  const custCount = db.prepare("SELECT COUNT(*) as c FROM customers WHERE tenant_id=?").get(t);
  const suppCount = db.prepare("SELECT COUNT(*) as c FROM suppliers WHERE tenant_id=?").get(t);
  const prodCount = db.prepare("SELECT COUNT(*) as c FROM products WHERE tenant_id=?").get(t);

  res.json({
    sales_orders: { count: soCount.c, total: soCount.total },
    purchase_orders: { count: poCount.c, total: poCount.total },
    accounts_receivable: ar.outstanding,
    accounts_payable: ap.outstanding,
    customers: custCount.c,
    suppliers: suppCount.c,
    products: prodCount.c,
  });
});

module.exports = router;
