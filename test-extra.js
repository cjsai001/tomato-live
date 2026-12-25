require('dotenv').config();
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { pool } = require('./db');
const { createToken } = require('./auth');
const base = 'http://localhost:3000';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function request(path, token, body, extra = {}) {
    const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    assert.ok(response.ok, path + ' returned ' + response.status);
    return response.json();
}

async function test() {
    const near = { lat: 10 + Math.random() * 20, lng: 70 + Math.random() * 20 };
    const { riders, customers, restaurants } = await request('/api/eval/actors', null, {
        riders: 2, customers: 1, restaurants: 1, near, rider_capacity: 1
    });
    const customer = customers[0], restaurant = restaurants[0];
    const admin = (await pool.query("INSERT INTO actors(name, role) VALUES('Test admin','admin') RETURNING id, role")).rows[0];
    const adminToken = createToken(admin);
    try {
        await request('/api/riders/' + riders[0].id + '/location', riders[0].token, near);
        const order = await request('/api/orders', customer.token, {
            restaurant_id: restaurant.id, total: 250, pickup: near,
            delivery: { lat: near.lat + 0.01, lng: near.lng + 0.01 }
        }, { 'Idempotency-Key': crypto.randomUUID() });
        const path = '/api/orders/' + order.id;
        const adminOrder = await request(path, adminToken);
        assert.equal(adminOrder.id, order.id);
        console.log('Admin JWT access passed');

        const support = await request('/api/support/ask', customer.token, {
            order_id: order.id, question: 'Why is my order late?'
        });
        assert.equal(support.status, 'PLACED');
        assert.equal(support.delay_reason, 'PAYMENT_PENDING');
        assert.equal(support.source, 'gemini');
        assert.match(support.answer, /payment pending/i);
        console.log('AI delay classification passed');

        console.log('Waiting 61 seconds for nearest rider to go offline...');
        await sleep(61000);
        await request('/api/riders/' + riders[1].id + '/location', riders[1].token,
            { lat: near.lat + 0.01, lng: near.lng });
        const event = { id: crypto.randomUUID(), type: 'payment.succeeded',
            data: { order_id: order.id, amount: 250 } };
        const t = Math.floor(Date.now() / 1000);
        const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
            .update(t + '.' + JSON.stringify(event)).digest('hex');
        await request('/api/payments/webhook', null, event, { 'X-Signature': `t=${t},v1=${sig}` });
        for (const status of ['ACCEPTED', 'READY']) {
            await request(path + '/status', restaurant.token, { status });
        }
        let offer;
        for (let i = 0; i < 30; i++) {
            const data = await request('/api/riders/' + riders[1].id + '/offers', riders[1].token);
            offer = data.offers.find(o => o.order_id === order.id);
            if (offer) break;
            await sleep(500);
        }
        assert.ok(offer, 'Available rider did not receive offer');
        const offline = await request('/api/riders/' + riders[0].id + '/offers', riders[0].token);
        assert.ok(!offline.offers.some(o => o.order_id === order.id));
        console.log('Offline rider exclusion passed');
        await request(path + '/status', customer.token, { status: 'CANCELLED' });
    } finally {
        await pool.query('DELETE FROM actors WHERE id = $1', [admin.id]);
    }
}

test().catch(err => { console.error(err); process.exitCode = 1; }).finally(() => pool.end());