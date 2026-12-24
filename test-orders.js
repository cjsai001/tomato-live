require('dotenv').config();
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const base = 'http://localhost:3000';

async function test() {
    const actors = await fetch(base + '/api/eval/actors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riders: 1, restaurants: 1, customers: 1,
            near: { lat: 13.08, lng: 80.27 }, rider_capacity: 2 })
    }).then(r => r.json());
    const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            Authorization: 'Bearer ' + actors.customers[0].token,
            'Idempotency-Key': 'test-order-1' },
        body: JSON.stringify({ restaurant_id: actors.restaurants[0].id,
            total: 250, pickup: { lat: 13.08, lng: 80.27 },
            delivery: { lat: 13.09, lng: 80.28 } })
    };
    const responses = await Promise.all([
        fetch(base + '/api/orders', options),
        fetch(base + '/api/orders', options)
    ]);
    const [first, second] = await Promise.all(responses.map(r => r.json()));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
    assert.equal(first.id, second.id);
    assert.equal(first.status, 'PLACED');
        const url = base + '/api/orders/' + first.id;
    const order = await fetch(url, { headers: {
        Authorization: 'Bearer ' + actors.customers[0].token
    }});
    assert.equal(order.status, 200);
    assert.equal((await order.json()).id, first.id);

    const denied = await fetch(url, { headers: {
        Authorization: 'Bearer ' + actors.riders[0].token
    }});
    assert.equal(denied.status, 403);
    assert.equal((await fetch(url)).status, 401);
    console.log('Order access tests passed');
        const setStatus = status => fetch(url + '/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            Authorization: 'Bearer ' + actors.restaurants[0].token },
        body: JSON.stringify({ status })
    });
    assert.equal((await setStatus('ACCEPTED')).status, 409);
    assert.equal((await setStatus('READY')).status, 409);
        const raw = JSON.stringify({
        id: crypto.randomUUID(),
        type: 'payment.succeeded',
        data: { order_id: first.id, amount: 250 }
    });
    const t = Math.floor(Date.now() / 1000);
    const signature = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET)
        .update(t + '.' + raw).digest('hex');
    const sendPayment = sig => fetch(base + '/api/payments/webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
            'X-Signature': `t=${t},v1=${sig}` },
        body: raw
    });
    assert.equal((await sendPayment('0'.repeat(64))).status, 401);
    assert.equal((await sendPayment(signature)).status, 200);
    assert.equal((await sendPayment(signature)).status, 409);
    const paid = await fetch(url, { headers: {
        Authorization: 'Bearer ' + actors.customers[0].token
    }}).then(r => r.json());
    assert.equal(paid.paid, true);
    assert.equal((await setStatus('ACCEPTED')).status, 200);
    assert.equal((await setStatus('READY')).status, 200);
    assert.equal((await setStatus('ACCEPTED')).status, 409);
    console.log('Order state machine tests passed');
    console.log('Payment signature and replay tests passed');
    console.log('Order creation and idempotency passed');
}
test().catch(err => { console.error(err); process.exitCode = 1; });