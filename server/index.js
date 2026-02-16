require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const { initDB } = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ────────────────────────────────────────────────────
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// Serve static frontend
app.use(express.static(path.join(__dirname, '..', 'public')));

// ── Health check (before auth-protected routes) ──────────────────
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ── API Routes ───────────────────────────────────────────────────
app.use('/api/auth', require('./routes/auth'));
app.use('/api/onboarding', require('./routes/onboarding'));
app.use('/api/sales-orders', require('./routes/sales-orders'));
app.use('/api/purchase-orders', require('./routes/purchase-orders'));
app.use('/api/accounting', require('./routes/accounting'));
// Master data last — its router.use(authMiddleware) catches all /api/* not matched above
app.use('/api', require('./routes/master-data'));

// ── API 404 — catch any unmatched /api/* before SPA fallback ─────
app.all('/api/*', (req, res) => {
  res.status(404).json({ error: `API route not found: ${req.method} ${req.path}` });
});

// ── API error handler — return JSON, not HTML ───────────────────
app.use('/api', (err, req, res, next) => {
  console.error('API Error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// ── SPA fallback (only non-API routes) ───────────────────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ── Initialize DB then start server ──────────────────────────────
async function start() {
  try {
    await initDB();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`
  ╔══════════════════════════════════════════════╗
  ║          Mini ERP - POC Server               ║
  ║──────────────────────────────────────────────║
  ║  Running on http://0.0.0.0:${PORT}             ║
  ║  Environment: ${process.env.NODE_ENV || 'development'}                  ║
  ╚══════════════════════════════════════════════╝
      `);
    });
  } catch (err) {
    console.error('Failed to start:', err);
    process.exit(1);
  }
}

start();
