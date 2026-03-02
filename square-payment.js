/**
 * Square payment routes (Express Router)
 * Mount this router on your existing Express app, for example:
 *
 *   const squarePaymentRouter = require('./square-payment');
 *   app.use('/payment', squarePaymentRouter);
 *
 * Then POST /payment with JSON:
 * {
 *   token: "cnon:...",        // Required: Card token from Square Web Payments SDK
 *   amount: 44.99,            // Required: Payment amount as number
 *   currency: "GBP",          // Optional: Currency code (defaults to GBP)
 *   locationId: "L06V00...",  // Optional: Square location ID
 *   customer: {               // Optional: Customer information
 *     firstName: "...",
 *     lastName: "...",
 *     email: "...",
 *     phone: "...",
 *     address: { ... }
 *   }
 * }
 */

require('dotenv').config();
const express = require('express');
const crypto = require('crypto');

const router = express.Router();

const ACCESS_TOKEN = process.env.SQUARE_ACCESS_TOKEN || '';
const ENVIRONMENT = process.env.SQUARE_ENVIRONMENT || 'sandbox';
const DEFAULT_LOCATION_ID = process.env.SQUARE_LOCATION_ID || '';

// Only allow this route from specific frontends
// Configure as comma‑separated list in .env, e.g.:
// PAYMENT_ALLOWED_ORIGINS=https://heatr-uk.com,https://www.heatr-uk.com,http://localhost,http://127.0.0.1
const ALLOWED_ORIGINS = [
  ...(process.env.PAYMENT_ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  // Optional single extra origin (e.g. dynamic Railway URL)
  process.env.ALLOWED_ORIGIN,
].filter(Boolean);

// Log configuration status on startup (without exposing token)
if (!ACCESS_TOKEN) {
  console.warn('SQUARE_ACCESS_TOKEN is not set. Payment endpoint will not work.');
} else {
  console.log(`Square API configured for ${ENVIRONMENT} environment`);
  if (DEFAULT_LOCATION_ID) {
    console.log('Default Square location ID configured');
  }
}

const SQUARE_BASE =
  ENVIRONMENT === 'production'
    ? 'https://connect.squareup.com'
    : 'https://connect.squareupsandbox.com';

// CORS + origin restriction just for /payment routes
router.use((req, res, next) => {
  const origin = req.headers.origin || '';

  if (!origin || !ALLOWED_ORIGINS.length) {
    // If there is no origin header (e.g. server-to-server call) or no allowlist configured,
    // let the request through without special CORS handling.
    return next();
  }

  if (!ALLOWED_ORIGINS.includes(origin)) {
    return res.status(403).json({ success: false, message: 'Origin not allowed' });
  }

  // For allowed origins, set tight CORS headers (override global if needed)
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }

  return next();
});

// Simple health check for this router: GET /payment/health
router.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'square-payment',
    configured: !!ACCESS_TOKEN,
    environment: ENVIRONMENT,
    hasLocationId: !!DEFAULT_LOCATION_ID,
    message: ACCESS_TOKEN
      ? 'Square is configured correctly'
      : 'SQUARE_ACCESS_TOKEN is missing. Set it in environment variables.',
  });
});

// Info endpoint: GET /payment
router.get('/', (req, res) => {
  res.json({
    service: 'Square Payment API',
    endpoint: 'POST /payment',
    status: 'running',
    configured: !!ACCESS_TOKEN,
    environment: ENVIRONMENT,
  });
});

// Main payment endpoint: POST /payment
router.post('/', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');

  if (!ACCESS_TOKEN) {
    return res.status(500).json({ success: false, message: 'Square not configured' });
  }

  const { token, amount, currency = 'GBP', locationId, customer } = req.body || {};

  if (!token || amount == null) {
    return res.status(400).json({ success: false, message: 'Missing token or amount' });
  }

  const finalLocationId = locationId || DEFAULT_LOCATION_ID;

  const amountNum = Number(amount);
  if (Number.isNaN(amountNum) || amountNum <= 0) {
    return res.status(400).json({ success: false, message: 'Invalid amount' });
  }

  const amountMinor = Math.round(amountNum * 100);
  const idempotencyKey = crypto.randomBytes(16).toString('hex');

  const payload = {
    source_id: token,
    amount_money: {
      amount: amountMinor,
      currency: (currency || 'GBP').toUpperCase(),
    },
    idempotency_key: idempotencyKey,
  };

  if (finalLocationId) {
    payload.location_id = finalLocationId;
  }

  if (customer) {
    payload.buyer_email_address = customer.email;
  }

  try {
    const squareRes = await fetch(`${SQUARE_BASE}/v2/payments`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
        'Square-Version': '2023-09-25',
      },
      body: JSON.stringify(payload),
    });

    const data = await squareRes.json();
    const status = squareRes.status;

    if (status === 200 && data.payment && data.payment.id) {
      return res.json({
        success: true,
        payment_id: data.payment.id,
        amount: amountNum,
        currency: (currency || 'GBP').toUpperCase(),
      });
    }

    const msg =
      (data.errors && data.errors[0] && (data.errors[0].detail || data.errors[0].code)) ||
      'Payment failed';
    return res.status(status >= 400 ? status : 402).json({ success: false, message: msg });
  } catch (err) {
    return res
      .status(500)
      .json({ success: false, message: err && err.message ? err.message : 'Server error' });
  }
});

module.exports = router;
