const express = require('express');
const bcrypt = require('bcryptjs');
const { v4: uuid } = require('uuid');
const { getDB } = require('../db');
const { generateToken, authMiddleware } = require('../auth');

const router = express.Router();

router.post('/register', async (req, res) => {
  try {
    const { email, password, full_name } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters' });

    const db = getDB();
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (existing) return res.status(409).json({ error: 'Email already registered' });

    const tenantId = uuid();
    db.prepare('INSERT INTO tenants(id) VALUES(?)').run(tenantId);

    const userId = uuid();
    const passwordHash = await bcrypt.hash(password, 10);
    db.prepare('INSERT INTO users(id, tenant_id, email, password_hash, full_name, role) VALUES(?,?,?,?,?,?)')
      .run(userId, tenantId, email, passwordHash, full_name || '', 'admin');

    const token = generateToken({ id: userId, tenant_id: tenantId, email, role: 'admin' });
    res.status(201).json({ token, user: { id: userId, email, full_name: full_name || '', role: 'admin', tenant_id: tenantId } });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });

    const db = getDB();
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) return res.status(401).json({ error: 'Invalid email or password' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

    const token = generateToken(user);
    const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(user.tenant_id);

    res.json({
      token,
      user: { id: user.id, email: user.email, full_name: user.full_name, role: user.role, tenant_id: user.tenant_id },
      tenant: { id: tenant.id, company_name: tenant.company_name, setup_completed: !!tenant.setup_completed, setup_step: tenant.setup_step },
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

router.get('/me', authMiddleware, (req, res) => {
  const db = getDB();
  const user = db.prepare('SELECT id, email, full_name, role, tenant_id FROM users WHERE id = ?').get(req.user.userId);
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.user.tenantId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  res.json({
    user,
    tenant: { id: tenant.id, company_name: tenant.company_name, setup_completed: !!tenant.setup_completed, setup_step: tenant.setup_step, currency: tenant.currency, industry: tenant.industry, country: tenant.country },
  });
});

module.exports = router;
