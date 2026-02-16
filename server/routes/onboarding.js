const express = require('express');
const multer = require('multer');
const path = require('path');
const { v4: uuid } = require('uuid');
const { getDB, generateDefaultCoA } = require('../db');
const { authMiddleware } = require('../auth');
const { scanInvoice } = require('../services/invoice-scanner');

const router = express.Router();

const storage = multer.diskStorage({
  destination: path.join(__dirname, '..', '..', 'uploads'),
  filename: (req, file, cb) => cb(null, `${uuid()}-${file.originalname}`),
});
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['.pdf', '.png', '.jpg', '.jpeg'];
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, allowed.includes(ext));
  },
});

router.post('/upload-invoice', authMiddleware, upload.single('invoice'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded. Accepted: PDF, PNG, JPG' });

    const result = await scanInvoice(req.file.path);
    const db = getDB();

    db.prepare('UPDATE tenants SET extracted_data = ?, setup_step = MAX(setup_step, 1) WHERE id = ?')
      .run(JSON.stringify(result.extracted), req.user.tenantId);

    const ext = result.extracted;
    if (ext.company_name) db.prepare('UPDATE tenants SET company_name = ? WHERE id = ? AND company_name = ""').run(ext.company_name, req.user.tenantId);
    if (ext.currency) db.prepare('UPDATE tenants SET currency = ? WHERE id = ?').run(ext.currency, req.user.tenantId);
    if (ext.country) db.prepare('UPDATE tenants SET country = ? WHERE id = ?').run(ext.country, req.user.tenantId);
    if (ext.tax_id) db.prepare('UPDATE tenants SET tax_id = ? WHERE id = ?').run(ext.tax_id, req.user.tenantId);

    res.json({ message: 'Invoice scanned successfully', confidence: result.confidence, extracted: result.extracted, raw_text_preview: result.raw_text.substring(0, 500) });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ error: 'Failed to process invoice' });
  }
});

router.get('/setup', authMiddleware, (req, res) => {
  const db = getDB();
  const tenant = db.prepare('SELECT * FROM tenants WHERE id = ?').get(req.user.tenantId);
  res.json({
    setup_completed: !!tenant.setup_completed, setup_step: tenant.setup_step,
    company_name: tenant.company_name, address: tenant.address, tax_id: tenant.tax_id,
    country: tenant.country, currency: tenant.currency, industry: tenant.industry,
    fiscal_year_start: tenant.fiscal_year_start, extracted_data: JSON.parse(tenant.extracted_data || '{}'),
  });
});

router.put('/setup', authMiddleware, (req, res) => {
  const { company_name, address, tax_id, country, currency, industry, fiscal_year_start, setup_step } = req.body;
  const db = getDB();
  // Build dynamic update
  const fields = [];
  const params = [];
  if (company_name !== undefined) { fields.push('company_name = ?'); params.push(company_name); }
  if (address !== undefined) { fields.push('address = ?'); params.push(address); }
  if (tax_id !== undefined) { fields.push('tax_id = ?'); params.push(tax_id); }
  if (country !== undefined) { fields.push('country = ?'); params.push(country); }
  if (currency !== undefined) { fields.push('currency = ?'); params.push(currency); }
  if (industry !== undefined) { fields.push('industry = ?'); params.push(industry); }
  if (fiscal_year_start !== undefined) { fields.push('fiscal_year_start = ?'); params.push(fiscal_year_start); }
  if (setup_step !== undefined) { fields.push('setup_step = ?'); params.push(setup_step); }

  if (fields.length > 0) {
    params.push(req.user.tenantId);
    db.prepare(`UPDATE tenants SET ${fields.join(', ')} WHERE id = ?`).run(...params);
  }
  res.json({ message: 'Setup updated' });
});

router.post('/setup/complete', authMiddleware, (req, res) => {
  try {
    const db = getDB();
    generateDefaultCoA(req.user.tenantId);
    db.prepare('UPDATE tenants SET setup_completed = 1 WHERE id = ?').run(req.user.tenantId);
    res.json({ message: 'Setup completed! Your Mini ERP is ready.' });
  } catch (err) {
    console.error('Setup complete error:', err);
    res.status(500).json({ error: 'Failed to complete setup' });
  }
});

module.exports = router;
