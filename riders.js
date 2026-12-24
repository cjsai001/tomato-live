const express = require('express');
const { pool, redis } = require('./db');
const { authenticate, requireRole } = require('./auth');
const router = express.Router();

router.post('/:id/location', authenticate, requireRole('rider'), async (req, res) => {
    if (req.user.id !== req.params.id) {
        return res.status(403).json({ error: 'Access denied' });
    }
    const { lat, lng } = req.body || {};
    if (!Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat) > 85 || Math.abs(lng) > 180) {
        return res.status(400).json({ error: 'Invalid coordinates' });
    }
    try {
        await redis.sendCommand(['GEOADD', 'riders:geo', String(lng), String(lat), req.user.id]);
        await redis.set('rider:location:' + req.user.id,
            JSON.stringify({ lat, lng, timestamp: Date.now() }), { EX: 60 });
        res.json({ success: true });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Location update failed' });
    }
});

router.get('/:id/offers', authenticate, requireRole('rider'), async (req, res) => {
    if (req.user.id !== req.params.id) {
        return res.status(403).json({ error: 'Access denied' });
    }
    try {
        const result = await pool.query(
            `SELECT id AS offer_id, order_id FROM offers
             WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > NOW()`,
            [req.user.id]
        );
        res.json({ offers: result.rows });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Could not fetch offers' });
    }
});

router.post('/:id/offers/:offerId/accept', authenticate, requireRole('rider'), async (req, res) => {
    if (req.user.id !== req.params.id) {
        return res.status(403).json({ error: 'Access denied' });
    }
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(req.params.offerId)) {
        return res.status(400).json({ error: 'Invalid offer ID' });
    }
    let client;
    try {
        client = await pool.connect();
        await client.query('BEGIN');
        const found = await client.query('SELECT * FROM offers WHERE id = $1 AND rider_id = $2',
            [req.params.offerId, req.user.id]);
        const offer = found.rows[0];
        if (!offer) {
            await client.query('ROLLBACK');
            return res.status(404).json({ error: 'Offer not found' });
        }
        const orders = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [offer.order_id]);
        const order = orders.rows[0];
        const riders = await client.query('SELECT capacity FROM actors WHERE id = $1 FOR UPDATE', [req.user.id]);
        const load = await client.query(
            "SELECT COUNT(*) AS used FROM orders WHERE rider_id = $1 AND status IN ('READY','PICKED_UP')", [req.user.id]
        );
        if (order.status !== 'READY' || order.rider_id ||
            Number(load.rows[0].used) >= riders.rows[0].capacity) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Order unavailable or rider full' });
        }
        const accepted = await client.query(
            `UPDATE offers SET status = 'ACCEPTED' WHERE id = $1
             AND status = 'PENDING' AND expires_at > clock_timestamp() RETURNING id`, [offer.id]
        );
        if (!accepted.rowCount) {
            await client.query('ROLLBACK');
            return res.status(409).json({ error: 'Offer expired or already accepted' });
        }
        await client.query('UPDATE orders SET rider_id = $1, updated_at = NOW() WHERE id = $2',
            [req.user.id, order.id]);
        await client.query('COMMIT');
        res.json({ success: true, order_id: order.id });
    } catch (err) {
        if (client) await client.query('ROLLBACK');
        console.error(err.message);
        res.status(500).json({ error: 'Offer acceptance failed' });
    } finally {
        if (client) client.release();
    }
});

module.exports = router;