require('dotenv').config();
const crypto = require('node:crypto');
const base = process.env.BASE_URL || 'http://localhost:3000';
const riderCount = Number(process.env.RIDERS || 100);
const orderCount = Number(process.env.ORDERS || 200);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(path, token, body, extra = {}) {
    const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    if (!response.ok) throw new Error(path + ' returned ' + response.status);
    return response.json();
}

async function batches(items, size, action) {
    for (let i = 0; i < items.length; i += size) {
        await Promise.all(items.slice(i, i + size).map(action));
    }
}

async function readyOrder(customer, restaurant, near) {
    const order = await request('/api/orders', customer.token, {
        restaurant_id: restaurant.id, total: 250, pickup: near,
        delivery: { lat: near.lat + Math.random() * 0.02, lng: near.lng + Math.random() * 0.02 }
    }, { 'Idempotency-Key': crypto.randomUUID() });
    const event = { id: crypto.randomUUID(), type: 'payment.succeeded',
        data: { order_id: order.id, amount: 250 } };
    const t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
        .update(t + '.' + JSON.stringify(event)).digest('hex');
    await request('/api/payments/webhook', null, event,
        { 'X-Signature': `t=${t},v1=${sig}` });
    for (const status of ['ACCEPTED', 'READY']) {
        await request('/api/orders/' + order.id + '/status', restaurant.token, { status });
    }
    return order.id;
}

async function run() {
    const started = Date.now();
    const near = { lat: 10 + Math.random() * 20, lng: 70 + Math.random() * 20 };
    const { riders, restaurants, customers } = await request('/api/eval/actors', null, {
        riders: riderCount, restaurants: 1, customers: 1, near, rider_capacity: 2
    });
    const restaurant = restaurants[0], customer = customers[0];
    let moving = false;
    async function moveRiders() {
        if (moving) return;
        moving = true;
        try {
            await batches(riders, 20, rider => request('/api/riders/' + rider.id + '/location', rider.token, {
                lat: near.lat + (Math.random() - 0.5) * 0.04,
                lng: near.lng + (Math.random() - 0.5) * 0.04
            }));
        } finally {
            moving = false;
        }
    }
    await moveRiders();
    const timer = setInterval(() => moveRiders().catch(console.error), 5000);
    try {
        const ids = new Set();
        await batches(Array.from({ length: orderCount }), 20, async () => {
            ids.add(await readyOrder(customer, restaurant, near));
        });
        console.log(`${ids.size} orders ready, ${riders.length} riders moving`);
                const assigned = new Map();
        const delivered = new Set();
        const deadline = started + 120000;
        let previous = 0;

        while (delivered.size < orderCount && Date.now() < deadline) {
            await batches(riders, 20, async rider => {
                const { offers } = await request('/api/riders/' + rider.id + '/offers', rider.token);
                const active = [];
                for (const offer of offers) {
                    if (!ids.has(offer.order_id)) continue;
                    try {
                        await request('/api/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', rider.token, {});
                    } catch (err) {
                        if (err.message.endsWith('returned 409')) continue;
                        throw err;
                    }
                    if (assigned.has(offer.order_id)) throw new Error('Double assignment detected');
                    assigned.set(offer.order_id, rider.id);
                    active.push(offer.order_id);
                    if (active.length > rider.capacity) throw new Error('Rider capacity exceeded');
                }
                for (const orderId of active) {
                    const order = await request('/api/orders/' + orderId, rider.token);
                    if (order.rider_id !== rider.id) throw new Error('Wrong assigned rider');
                    for (const status of ['PICKED_UP', 'DELIVERED']) {
                        await request('/api/orders/' + orderId + '/status', rider.token, { status });
                    }
                    delivered.add(orderId);
                }
            });
            if (delivered.size !== previous) {
                console.log(`Delivered ${delivered.size}/${orderCount}`);
                previous = delivered.size;
            }
            if (delivered.size < orderCount) await sleep(500);
        }
        if (delivered.size !== orderCount || assigned.size !== orderCount) {
            throw new Error(`Only ${delivered.size}/${orderCount} delivered in two minutes`);
        }
        console.log(`PASS: ${delivered.size} deliveries, zero duplicate assignments, capacity respected`);
        console.log(`Elapsed: ${((Date.now() - started) / 1000).toFixed(1)} seconds`);
    } finally {
        clearInterval(timer);
    }
}

run().catch(err => { console.error(err); process.exitCode = 1; });