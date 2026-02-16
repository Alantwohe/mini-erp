const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, '..', 'data', 'mini-erp.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

let db = null;

// ── Wrapper: provides better-sqlite3-like sync API over sql.js ───
class DBWrapper {
  constructor(rawDb) { this.rawDb = rawDb; }

  exec(sql) { this.rawDb.run(sql); this._save(); }

  prepare(sql) {
    const rawDb = this.rawDb;
    const wrapper = this;
    return {
      get(...params) {
        let stmt;
        try {
          stmt = rawDb.prepare(sql);
          if (params.length > 0) stmt.bind(params);
          if (stmt.step()) return stmt.getAsObject();
          return undefined;
        } finally { if (stmt) stmt.free(); }
      },
      all(...params) {
        let stmt;
        try {
          stmt = rawDb.prepare(sql);
          if (params.length > 0) stmt.bind(params);
          const rows = [];
          while (stmt.step()) rows.push(stmt.getAsObject());
          return rows;
        } finally { if (stmt) stmt.free(); }
      },
      run(...params) {
        let stmt;
        try {
          stmt = rawDb.prepare(sql);
          if (params.length > 0) stmt.bind(params);
          stmt.step();
          const changes = rawDb.getRowsModified();
          wrapper._save();
          return { changes };
        } finally { if (stmt) stmt.free(); }
      },
    };
  }

  transaction(fn) {
    const self = this;
    return function (...args) {
      self.rawDb.run('BEGIN TRANSACTION');
      try {
        const result = fn(...args);
        self.rawDb.run('COMMIT');
        self._save();
        return result;
      } catch (err) {
        self.rawDb.run('ROLLBACK');
        throw err;
      }
    };
  }

  pragma(str) { try { this.rawDb.run(`PRAGMA ${str}`); } catch (e) {} }

  _save() {
    try {
      const data = this.rawDb.export();
      fs.writeFileSync(DB_PATH, Buffer.from(data));
    } catch (e) { console.error('DB save error:', e.message); }
  }
}

// ── Async init (called once at server start) ─────────────────────
async function initDB() {
  if (db) return db;

  const SQL = await initSqlJs();
  let rawDb;
  if (fs.existsSync(DB_PATH)) {
    rawDb = new SQL.Database(fs.readFileSync(DB_PATH));
  } else {
    rawDb = new SQL.Database();
  }

  db = new DBWrapper(rawDb);
  db.pragma('foreign_keys = ON');

  // Create tables
  const tables = [
    `CREATE TABLE IF NOT EXISTS tenants (id TEXT PRIMARY KEY, company_name TEXT NOT NULL DEFAULT '', address TEXT DEFAULT '', tax_id TEXT DEFAULT '', country TEXT DEFAULT '', currency TEXT DEFAULT 'USD', industry TEXT DEFAULT '', fiscal_year_start INTEGER DEFAULT 1, setup_completed INTEGER DEFAULT 0, setup_step INTEGER DEFAULT 0, extracted_data TEXT DEFAULT '{}', created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, tenant_id TEXT, email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, full_name TEXT DEFAULT '', role TEXT DEFAULT 'admin', verified INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS gl_accounts (id TEXT PRIMARY KEY, tenant_id TEXT, account_code TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL, is_active INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), UNIQUE(tenant_id, account_code))`,
    `CREATE TABLE IF NOT EXISTS customers (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT NOT NULL, email TEXT DEFAULT '', phone TEXT DEFAULT '', address TEXT DEFAULT '', tax_id TEXT DEFAULT '', payment_terms INTEGER DEFAULT 30, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT NOT NULL, email TEXT DEFAULT '', phone TEXT DEFAULT '', address TEXT DEFAULT '', tax_id TEXT DEFAULT '', payment_terms INTEGER DEFAULT 30, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, tenant_id TEXT, sku TEXT DEFAULT '', name TEXT NOT NULL, description TEXT DEFAULT '', unit_price REAL DEFAULT 0, cost_price REAL DEFAULT 0, uom TEXT DEFAULT 'EA', track_inventory INTEGER DEFAULT 1, stock_quantity REAL DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS sales_orders (id TEXT PRIMARY KEY, tenant_id TEXT, order_number TEXT NOT NULL, customer_id TEXT, status TEXT DEFAULT 'draft', order_date TEXT NOT NULL, delivery_date TEXT, subtotal REAL DEFAULT 0, tax_amount REAL DEFAULT 0, total REAL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS sales_order_items (id TEXT PRIMARY KEY, sales_order_id TEXT, product_id TEXT, product_name TEXT DEFAULT '', quantity REAL DEFAULT 1, unit_price REAL DEFAULT 0, tax_rate REAL DEFAULT 0, line_total REAL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS purchase_orders (id TEXT PRIMARY KEY, tenant_id TEXT, po_number TEXT NOT NULL, supplier_id TEXT, status TEXT DEFAULT 'draft', order_date TEXT NOT NULL, expected_date TEXT, subtotal REAL DEFAULT 0, tax_amount REAL DEFAULT 0, total REAL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS purchase_order_items (id TEXT PRIMARY KEY, purchase_order_id TEXT, product_id TEXT, product_name TEXT DEFAULT '', quantity REAL DEFAULT 1, unit_price REAL DEFAULT 0, tax_rate REAL DEFAULT 0, line_total REAL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS journal_entries (id TEXT PRIMARY KEY, tenant_id TEXT, entry_number TEXT NOT NULL, entry_date TEXT NOT NULL, description TEXT DEFAULT '', source_type TEXT DEFAULT 'manual', source_id TEXT, posted INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS journal_lines (id TEXT PRIMARY KEY, journal_entry_id TEXT, gl_account_id TEXT, account_code TEXT DEFAULT '', account_name TEXT DEFAULT '', debit REAL DEFAULT 0, credit REAL DEFAULT 0, description TEXT DEFAULT '')`,
    `CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, tenant_id TEXT, invoice_number TEXT NOT NULL, direction TEXT NOT NULL, partner_type TEXT, partner_id TEXT, partner_name TEXT DEFAULT '', invoice_date TEXT, due_date TEXT, subtotal REAL DEFAULT 0, tax_amount REAL DEFAULT 0, total REAL DEFAULT 0, paid_amount REAL DEFAULT 0, status TEXT DEFAULT 'draft', source_order_id TEXT, journal_entry_id TEXT, pdf_path TEXT, created_at TEXT DEFAULT (datetime('now')))`,
    `CREATE TABLE IF NOT EXISTS sequences (tenant_id TEXT NOT NULL, type TEXT NOT NULL, next_val INTEGER DEFAULT 1, PRIMARY KEY(tenant_id, type))`,
  ];
  for (const sql of tables) rawDb.run(sql);

  db._save();
  console.log('Database initialized');
  return db;
}

// ── Sync getter (use in routes — only works after initDB) ────────
function getDB() {
  if (!db) throw new Error('DB not initialized');
  return db;
}

// ── Sequence number ──────────────────────────────────────────────
function nextSequence(tenantId, type, prefix) {
  const d = getDB();
  const row = d.prepare('SELECT next_val FROM sequences WHERE tenant_id = ? AND type = ?').get(tenantId, type);
  let nextVal;
  if (row) {
    nextVal = row.next_val + 1;
    d.prepare('UPDATE sequences SET next_val = ? WHERE tenant_id = ? AND type = ?').run(nextVal, tenantId, type);
  } else {
    nextVal = 1;
    d.prepare('INSERT INTO sequences(tenant_id, type, next_val) VALUES(?, ?, ?)').run(tenantId, type, 1);
  }
  return `${prefix}${String(nextVal).padStart(5, '0')}`;
}

// ── Default Chart of Accounts ────────────────────────────────────
function generateDefaultCoA(tenantId) {
  const { v4: uuid } = require('uuid');
  const d = getDB();
  const accounts = [
    { code: '1000', name: 'Cash', type: 'asset' },
    { code: '1100', name: 'Bank Account', type: 'asset' },
    { code: '1200', name: 'Accounts Receivable', type: 'asset' },
    { code: '1300', name: 'Inventory', type: 'asset' },
    { code: '1400', name: 'Prepaid Expenses', type: 'asset' },
    { code: '1500', name: 'Fixed Assets', type: 'asset' },
    { code: '2000', name: 'Accounts Payable', type: 'liability' },
    { code: '2100', name: 'Accrued Liabilities', type: 'liability' },
    { code: '2200', name: 'Tax Payable', type: 'liability' },
    { code: '2300', name: 'Short-term Loans', type: 'liability' },
    { code: '2500', name: 'Long-term Loans', type: 'liability' },
    { code: '3000', name: 'Owner Equity', type: 'equity' },
    { code: '3100', name: 'Retained Earnings', type: 'equity' },
    { code: '4000', name: 'Sales Revenue', type: 'revenue' },
    { code: '4100', name: 'Service Revenue', type: 'revenue' },
    { code: '4200', name: 'Other Income', type: 'revenue' },
    { code: '5000', name: 'Cost of Goods Sold', type: 'expense' },
    { code: '5100', name: 'Salaries & Wages', type: 'expense' },
    { code: '5200', name: 'Rent Expense', type: 'expense' },
    { code: '5300', name: 'Utilities', type: 'expense' },
    { code: '5400', name: 'Office Supplies', type: 'expense' },
    { code: '5500', name: 'Depreciation', type: 'expense' },
    { code: '5600', name: 'Insurance', type: 'expense' },
    { code: '5700', name: 'Marketing & Advertising', type: 'expense' },
    { code: '5800', name: 'Travel & Entertainment', type: 'expense' },
    { code: '5900', name: 'Miscellaneous Expense', type: 'expense' },
  ];
  for (const a of accounts) {
    try {
      d.prepare('INSERT INTO gl_accounts(id,tenant_id,account_code,name,type) VALUES(?,?,?,?,?)')
        .run(uuid(), tenantId, a.code, a.name, a.type);
    } catch (e) { /* ignore duplicates */ }
  }
}

module.exports = { initDB, getDB, nextSequence, generateDefaultCoA };
