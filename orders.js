const express = require('express');
const { pool } = require('./db');
const { authenticate, requireRole } = require('./auth');
const router = express.Router();

function validPoint(point) {
    return point && Number.isFinite(point.lat) &&
        Number.isFinite(point.lng) &&
        Math.abs(point.lat) <= 85 &&
        Math.abs(point.lng) <= 180;
}

function orderJson(order) {
    return { ...order, total: Number(order.total) };
}

router.post('/', authenticate, requireRole('customer'), async (req, res) => {
    const key = req.get('Idempotency-Key');
    const { restaurant_id, total, pickup, delivery } = req.body || {};
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

    if (!key || key.length > 200 || !uuid.test(restaurant_id || '') ||
        !Number.isFinite(total) || total <= 0 || total > 99999999.99 ||
        !validPoint(pickup) || !validPoint(delivery)) {
        return res.status(400).json({ error: 'Invalid order details' });
    }
    try {
        const restaurant = await pool.query(
            "SELECT id FROM actors WHERE id = $1 AND role = 'restaurant'",
            [restaurant_id]
        );
        if (!restaurant.rowCount) {
            return res.status(404).json({ error: 'Restaurant not found' });
        }
        const result = await pool.query(
            `INSERT INTO orders (customer_id, restaurant_id, total,
                idempotency_key, pickup_lat, pickup_lng, delivery_lat, delivery_lng)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
             ON CONFLICT (customer_id, idempotency_key) DO NOTHING
             RETURNING *`,
            [req.user.id, restaurant_id, total, key,
                pickup.lat, pickup.lng, delivery.lat, delivery.lng]
        );
        if (result.rowCount) {
            return res.status(201).json(orderJson(result.rows[0]));
        }
        const existing = await pool.query(
            'SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2',
            [req.user.id, key]
        );
        return res.json(orderJson(existing.rows[0]));
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Could not create order' });
    }
});

router.get('/:id', authenticate, async (req, res) => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(req.params.id)) {
        return res.status(400).json({ error: 'Invalid order ID' });
    }
    try {
        const result = await pool.query(
            'SELECT * FROM orders WHERE id = $1', [req.params.id]
        );
        const order = result.rows[0];
        if (!order) return res.status(404).json({ error: 'Order not found' });
        const user = req.user;
        const allowed = user.role === 'admin' ||
            (user.role === 'customer' && user.id === order.customer_id) ||
            (user.role === 'restaurant' && user.id === order.restaurant_id) ||
            (user.role === 'rider' && user.id === order.rider_id);
        if (!allowed) return res.status(403).json({ error: 'Access denied' });
        res.json(orderJson(order));
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Could not fetch order' });
    }
});

module.exports = router;