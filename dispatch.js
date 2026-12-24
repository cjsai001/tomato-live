const { pool, redis } = require('./db');

async function chooseRider(client, order) {
    const ids = await redis.sendCommand([
        'GEOSEARCH', 'riders:geo', 'FROMLONLAT',
        String(order.pickup_lng), String(order.pickup_lat),
        'BYRADIUS', '5', 'km', 'ASC'
    ]);
    for (const id of ids) {
        if (!await redis.exists('rider:location:' + id)) continue;

        const recent = await client.query(
            `SELECT id FROM offers WHERE order_id = $1 AND rider_id = $2
             AND status = 'EXPIRED' AND expires_at > NOW() - INTERVAL '60 seconds'`,
            [order.id, id]
        );
        if (recent.rowCount) continue;

        const rider = await client.query(
            "SELECT capacity FROM actors WHERE id = $1 AND role = 'rider' FOR UPDATE SKIP LOCKED",
            [id]
        );
        if (!rider.rowCount) continue;

        const load = await client.query(
            `SELECT (SELECT COUNT(*) FROM orders WHERE rider_id = $1
                AND status IN ('READY','PICKED_UP')) +
                (SELECT COUNT(*) FROM offers WHERE rider_id = $1
                AND status = 'PENDING' AND expires_at > NOW()) AS used`, [id]
        );
        if (Number(load.rows[0].used) < rider.rows[0].capacity) return id;
    }
    return null;
}

async function processJob() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const jobs = await client.query(
            `SELECT order_id FROM dispatch_jobs WHERE next_attempt_at <= NOW()
             ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED`
        );
        if (!jobs.rowCount) {
            await client.query('COMMIT');
            return false;
        }
        const id = jobs.rows[0].order_id;
        const result = await client.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
        const order = result.rows[0];
        if (order.status !== 'READY' || order.rider_id) {
            await client.query('DELETE FROM dispatch_jobs WHERE order_id = $1', [id]);
        } else {
            await client.query(
                "UPDATE offers SET status = 'EXPIRED' WHERE order_id = $1 AND status = 'PENDING' AND expires_at <= NOW()", [id]
            );
            const pending = await client.query(
                "SELECT expires_at FROM offers WHERE order_id = $1 AND status = 'PENDING'", [id]
            );
            if (pending.rowCount) {
                await client.query('UPDATE dispatch_jobs SET next_attempt_at = $1 WHERE order_id = $2', [pending.rows[0].expires_at, id]);
            } else {
                const rider = await chooseRider(client, order);
                if (rider) {
                    const offer = await client.query(
                        `INSERT INTO offers(order_id, rider_id, expires_at)
                         VALUES($1,$2,NOW() + INTERVAL '30 seconds') RETURNING expires_at`,
                        [id, rider]
                    );
                    await client.query('UPDATE dispatch_jobs SET next_attempt_at = $1 WHERE order_id = $2', [offer.rows[0].expires_at, id]);
                } else {
                    await client.query("UPDATE dispatch_jobs SET next_attempt_at = NOW() + INTERVAL '2 seconds' WHERE order_id = $1", [id]);
                }
            }
        }
        await client.query('COMMIT');
        return true;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

function startDispatch() {
    async function tick() {
        try {
            for (let i = 0; i < 10; i++) {
                if (!await processJob()) break;
            }
        } catch (err) {
            console.error('Dispatch:', err.message);
        }
        setTimeout(tick, 500);
    }
    tick();
}
module.exports = { startDispatch };