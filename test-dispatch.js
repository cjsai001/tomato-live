require('dotenv').config();
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const base = process.env.BASE_URL || 'http://localhost:3000';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(path, token, body, extra = {}) {
    const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, data: await response.json() };
}

async function waitFor(fn, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const result = await fn();
        if (result) return result;
        await sleep(500);
    }
    throw new Error('Timed out waiting for offer');
}

async function test() {
    const near = { lat: 10 + Math.random() * 20, lng: 70 + Math.random() * 20 };
    const seeded = await request('/api/eval/actors', null, {
        riders: 2, restaurants: 1, customers: 1, near, rider_capacity: 1
    });
    assert.equal(seeded.status, 200);
    const { riders, restaurants, customers } = seeded.data;
    const customer = customers[0], restaurant = restaurants[0];
    const ping = async () => {
        for (let i = 0; i < riders.length; i++) {
            await request('/api/riders/' + riders[i].id + '/location', riders[i].token,
                { lat: near.lat + i * 0.01, lng: near.lng });
        }
    };
    await ping();
    const timer = setInterval(() => ping().catch(console.error), 5000);
    const getOffers = async rider => (await request('/api/riders/' + rider.id + '/offers', rider.token)).data.offers;
    const accept = (rider, offer) => request('/api/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', rider.token, {});

    async function readyOrder() {
        const created = await request('/api/orders', customer.token, {
            restaurant_id: restaurant.id, total: 250, pickup: near,
            delivery: { lat: near.lat + 0.02, lng: near.lng }
        }, { 'Idempotency-Key': crypto.randomUUID() });
        assert.equal(created.status, 201);
        const id = created.data.id;
        const event = { id: crypto.randomUUID(), type: 'payment.succeeded',
            data: { order_id: id, amount: 250 } };
        const t = Math.floor(Date.now() / 1000);
        const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
            .update(t + '.' + JSON.stringify(event)).digest('hex');
        assert.equal((await request('/api/payments/webhook', null, event,
            { 'X-Signature': `t=${t},v1=${sig}` })).status, 200);
        for (const status of ['ACCEPTED', 'READY']) {
            assert.equal((await request('/api/orders/' + id + '/status', restaurant.token, { status })).status, 200);
        }
        return id;
    }

    try {
        const ids = await Promise.all([readyOrder(), readyOrder()]);
        const offers = await waitFor(async () => {
            const lists = await Promise.all(riders.map(getOffers));
            const matched = lists.map(list => list.filter(o => ids.includes(o.order_id)));
            return matched.every(list => list.length === 1) ? matched.map(list => list[0]) : null;
        });
        assert.notEqual(offers[0].order_id, offers[1].order_id);
        const accepted = await Promise.all(riders.map((r, i) => accept(r, offers[i])));
        assert.ok(accepted.every(r => r.status === 200));
        const third = await readyOrder();
        await sleep(3000);
        const full = await Promise.all(riders.map(getOffers));
        assert.ok(full.every(list => !list.some(o => o.order_id === third)));
        console.log('Concurrent dispatch and capacity tests passed');

        for (const id of ids) {
            assert.equal((await request('/api/orders/' + id + '/status', customer.token,
                { status: 'CANCELLED' })).status, 200);
        }
        const first = await waitFor(async () => (await getOffers(riders[0])).find(o => o.order_id === third));
        console.log('Waiting for the 30-second offer to expire...');
        const second = await waitFor(async () => (await getOffers(riders[1])).find(o => o.order_id === third), 45000);
        assert.equal((await accept(riders[0], first)).status, 409);
        assert.equal((await accept(riders[1], second)).status, 200);
        const assigned = await request('/api/orders/' + third, customer.token);
        assert.equal(assigned.data.rider_id, riders[1].id);
        console.log('Offer expiry, late acceptance and reassignment tests passed');
        await request('/api/orders/' + third + '/status', customer.token, { status: 'CANCELLED' });
    } finally {
        clearInterval(timer);
    }
}

test().catch(err => { console.error(err); process.exitCode = 1; });