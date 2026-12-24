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
    console.log('Order creation and idempotency passed');
}
test().catch(err => { console.error(err); process.exitCode = 1; });