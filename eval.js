const express = require('express');
const { pool } = require('./db');
const { createToken } = require('./auth');
const router = express.Router();

async function createActors(role, count, capacity, near) {
    const result = await pool.query(
        `INSERT INTO actors (name, role, capacity, lat, lng)
         SELECT $1::text || ' ' || n, $1, $2, $3, $4
         FROM generate_series(1, $5::int) AS n
         RETURNING id, role, capacity`,
        [role, capacity, near.lat, near.lng, count]
    );
    return result.rows.map(actor => ({
        id: actor.id,
        token: createToken(actor),
        ...(role === 'rider' ? { capacity: actor.capacity } : {})
    }));
}

router.post('/actors', async (req, res) => {
    if (process.env.ENABLE_EVAL !== 'true') {
        return res.status(404).json({ error: 'Not found' });
    }
    const { riders, restaurants, customers, near, rider_capacity = 2 } = req.body || {};
    const counts = [riders, restaurants, customers];
    if (!counts.every(n => Number.isInteger(n) && n >= 0 && n <= 1000) ||
        !near || !Number.isFinite(near.lat) || !Number.isFinite(near.lng) ||
        Math.abs(near.lat) > 85 || Math.abs(near.lng) > 180 ||
        !Number.isInteger(rider_capacity) || rider_capacity < 1) {
        return res.status(400).json({ error: 'Invalid actor details' });
    }
    try {
        res.json({
            riders: await createActors('rider', riders, rider_capacity, near),
            restaurants: await createActors('restaurant', restaurants, 0, near),
            customers: await createActors('customer', customers, 0, near)
        });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Could not create actors' });
    }
});

module.exports = router;