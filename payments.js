const express = require('express');
const crypto = require('node:crypto');
const { pool } = require('./db');
const router = express.Router();

function verifySignature(raw, header) {
    if (!header || !process.env.WEBHOOK_SECRET) return false;
    const parts = Object.fromEntries(header.split(',').map(p => p.trim().split('=')));
    const timestamp = Number(parts.t);
    if (!Number.isSafeInteger(timestamp) ||
        Math.abs(Date.now() / 1000 - timestamp) > 300 ||
        !/^[a-f0-9]{64}$/i.test(parts.v1 || '')) return false;

    const expected = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
        .update(parts.t + '.')
        .update(raw)
        .digest();
    return crypto.timingSafeEqual(expected, Buffer.from(parts.v1, 'hex'));
}

router.post('/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !verifySignature(req.body, req.get('X-Signature'))) {
        return res.status(401).json({ error: 'Invalid signature' });
    }
    let event;
    try { event = JSON.parse(req.body.toString()); }
    catch { return res.status(400).json({ error: 'Invalid JSON' }); }

    const { id, type, data } = event || {};
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (typeof id !== 'string' || !id || type !== 'payment.succeeded' ||
        !data || !uuid.test(data.order_id || '') || !Number.isFinite(data.amount)) {
        return res.status(400).json({ error: 'Invalid payment event' });
    }

    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const result = await client.query(
            'SELECT * FROM orders WHERE id = $1 FOR UPDATE', [data.order_id]
        );
        const order = result.rows[0];
        if (!order || Number(order.total) !== data.amount) {
            await client.query('ROLLBACK');
            return res.status(400).json({ error: 'Order or amount invalid' });
        }
        const saved = await client.query(
            `INSERT INTO payment_events(event_id, order_id) VALUES($1,$2)
             ON CONFLICT(event_id) DO NOTHING RETURNING event_id`,
            [id, data.order_id]
        );
        if (!saved.rowCount || order.paid || order.status !== 'PLACED') {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Payment already processed or order closed' });
        }
        await client.query(
            'UPDATE orders SET paid = TRUE, updated_at = NOW() WHERE id = $1',
            [data.order_id]
        );
        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        console.error(err.message);
        res.status(500).json({ error: 'Payment processing failed' });
    } finally {
        if (client) client.release();
    }
});

module.exports = router;