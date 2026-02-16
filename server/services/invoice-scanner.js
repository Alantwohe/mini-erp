const pdfParse = require('pdf-parse');
const fs = require('fs');

/**
 * Extract key business data from an uploaded invoice PDF.
 * This POC uses pdf-parse for text extraction + regex patterns.
 * In production, replace with AWS Textract for better accuracy.
 */
async function scanInvoice(filePath) {
  const buffer = fs.readFileSync(filePath);
  let text = '';

  try {
    const data = await pdfParse(buffer);
    text = data.text || '';
  } catch (err) {
    console.error('PDF parse error:', err.message);
    // If PDF parsing fails, return empty extraction
    return { raw_text: '', extracted: {}, confidence: 'low' };
  }

  const extracted = {};

  // ── Company name: usually the first prominent line ──
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  if (lines.length > 0) {
    // Heuristic: first non-trivial line is often the company name
    for (const line of lines.slice(0, 5)) {
      if (line.length > 3 && line.length < 100 && !/^(invoice|date|page|bill|ship)/i.test(line)) {
        extracted.company_name = line;
        break;
      }
    }
  }

  // ── Tax ID / VAT patterns ──
  const taxPatterns = [
    /(?:tax\s*id|tin|vat\s*(?:no|number|id)|gst\s*(?:no|number)|ein)[:\s]*([A-Z0-9\-\.]{5,20})/i,
    /(?:ust[.-]?id[.-]?nr|steuernummer)[:\s]*([A-Z]{2}[0-9]{7,12})/i,
    /\b([A-Z]{2}\d{9,12})\b/,  // EU VAT format
  ];
  for (const p of taxPatterns) {
    const m = text.match(p);
    if (m) { extracted.tax_id = m[1].trim(); break; }
  }

  // ── Address ──
  const addrPatterns = [
    /(?:address|street|addr)[:\s]*(.+?)(?:\n|$)/i,
    /\d{1,5}\s+[\w\s]+(?:street|str|ave|avenue|road|rd|blvd|lane|ln|drive|dr|way|plaza|pl)[\s,]*[\w\s]*\d{5}/i,
  ];
  for (const p of addrPatterns) {
    const m = text.match(p);
    if (m) { extracted.address = m[0].trim(); break; }
  }

  // ── Currency ──
  const currencyMatch = text.match(/(?:USD|EUR|GBP|CHF|JPY|CNY|INR|AUD|CAD|SGD)/);
  if (currencyMatch) extracted.currency = currencyMatch[0];

  // ── Email ──
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch) extracted.email = emailMatch[0];

  // ── Phone ──
  const phoneMatch = text.match(/(?:tel|phone|fax)[:\s]*([\+\d\s\-\(\)]{7,20})/i);
  if (phoneMatch) extracted.phone = phoneMatch[1].trim();

  // ── Invoice number ──
  const invMatch = text.match(/(?:invoice|inv)[.\s#:]*([A-Z0-9\-]{3,20})/i);
  if (invMatch) extracted.invoice_number = invMatch[1].trim();

  // ── Date ──
  const dateMatch = text.match(/(?:date|dated)[:\s]*(\d{1,2}[\/.\\-]\d{1,2}[\/.\\-]\d{2,4})/i);
  if (dateMatch) extracted.invoice_date = dateMatch[1];

  // ── Total amount ──
  const totalMatch = text.match(/(?:total|amount\s*due|grand\s*total|balance\s*due)[:\s]*[\$€£]?\s*([\d,]+\.?\d{0,2})/i);
  if (totalMatch) extracted.total_amount = totalMatch[1].replace(/,/g, '');

  // ── Line items (simplified) ──
  const lineItemPattern = /(\d+)\s+([\w\s]+?)\s+(\d+\.?\d*)\s+(\d+\.?\d*)\s+(\d+\.?\d*)/g;
  const lineItems = [];
  let match;
  while ((match = lineItemPattern.exec(text)) !== null && lineItems.length < 20) {
    lineItems.push({
      quantity: parseFloat(match[1]),
      description: match[2].trim(),
      unit_price: parseFloat(match[4]),
      total: parseFloat(match[5]),
    });
  }
  if (lineItems.length > 0) extracted.line_items = lineItems;

  // ── Country detection ──
  const countries = {
    'Germany': 'DE', 'Deutschland': 'DE', 'United States': 'US', 'USA': 'US',
    'United Kingdom': 'GB', 'UK': 'GB', 'France': 'FR', 'Italy': 'IT',
    'Spain': 'ES', 'Netherlands': 'NL', 'Switzerland': 'CH', 'Austria': 'AT',
    'Canada': 'CA', 'Australia': 'AU', 'Japan': 'JP', 'China': 'CN',
    'Singapore': 'SG', 'India': 'IN', 'Brazil': 'BR', 'Mexico': 'MX',
  };
  for (const [name, code] of Object.entries(countries)) {
    if (text.includes(name)) { extracted.country = code; break; }
  }

  const fieldCount = Object.keys(extracted).length;
  const confidence = fieldCount >= 5 ? 'high' : fieldCount >= 3 ? 'medium' : 'low';

  return { raw_text: text.substring(0, 2000), extracted, confidence };
}

module.exports = { scanInvoice };
