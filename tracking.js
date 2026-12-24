const express = require('express');
const { pool, redis } = require('./db');
const { authenticate } = require('./auth');
const router = express.Router();

function distanceKm(a, b) {
    const rad = value => value * Math.PI / 180;
    const dLat = rad(b.lat - a.lat);
    const dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 +
        Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) *
        Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
}

function etaMinutes(order, location) {
    if (order.status === 'DELIVERED') return 0;
    if (!location || order.status === 'CANCELLED') return null;
    const pickup = { lat: order.pickup_lat, lng: order.pickup_lng };
    const delivery = { lat: order.delivery_lat, lng: order.delivery_lng };
    const km = order.status === 'PICKED_UP'
        ? distanceKm(location, delivery)
        : distanceKm(location, pickup) + distanceKm(pickup, delivery);
    return Math.max(1, Math.ceil(km * 1.3 / 25 * 60));
}

router.get('/:id/track', authenticate, async (req, res) => {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(req.params.id)) {
        return res.status(400).json({ error: 'Invalid order ID' });
    }
    const findOrder = async () => (await pool.query(
        'SELECT * FROM orders WHERE id = $1', [req.params.id]
    )).rows[0];

    let first;
    try { first = await findOrder(); }
    catch { return res.status(500).json({ error: 'Tracking unavailable' }); }
    if (!first) return res.status(404).json({ error: 'Order not found' });
    if (req.user.role !== 'admin' &&
        !(req.user.role === 'customer' && req.user.id === first.customer_id)) {
        return res.status(403).json({ error: 'Access denied' });
    }
    res.set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
    });
    res.flushHeaders();
    let timer, previous = '', closed = false;
    let lastSent = Date.now();
    res.on('close', () => { closed = true; clearTimeout(timer); });

    async function sendUpdate(order) {
        if (closed) return;
        try {
            const raw = order.rider_id ? await redis.get('rider:location:' + order.rider_id) : null;
            const location = raw ? JSON.parse(raw) : null;
            const data = JSON.stringify({ order_id: order.id, status: order.status,
                rider_id: order.rider_id, location, eta_minutes: etaMinutes(order, location) });
            if (closed) return;
            if (data !== previous) {
                res.write('data: ' + data + '\n\n');
                previous = data;
                lastSent = Date.now();
            } else if (Date.now() - lastSent > 15000) {
                res.write(': heartbeat\n\n');
                lastSent = Date.now();
            }
            if (['DELIVERED', 'CANCELLED'].includes(order.status)) return res.end();
            timer = setTimeout(async () => {
                try { await sendUpdate(await findOrder()); }
                catch { res.end(); }
            }, 1000);
        } catch (err) {
            console.error(err.message);
            res.end();
        }
    }
    await sendUpdate(first);
});

module.exports = router;