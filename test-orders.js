require('dotenv').config();
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const base = process.env.BASE_URL || 'http://localhost:3000';

async function test() {
    const near = { lat: 10 + Math.random() * 20, lng: 70 + Math.random() * 20 };
    const actors = await fetch(base + '/api/eval/actors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riders: 1, restaurants: 1, customers: 1,
            near, rider_capacity: 2 })
    }).then(r => r.json());
    const rider = actors.riders[0];
    const riderHeaders = { 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + rider.token };
    const location = await fetch(base + '/api/riders/' + rider.id + '/location', {
        method: 'POST', headers: riderHeaders,
        body: JSON.stringify(near)
    });
    assert.equal(location.status, 200);
    console.log('Rider location test passed');

    const customerHeaders = { 'Content-Type': 'application/json',
        Authorization: 'Bearer ' + actors.customers[0].token };
    const options = {
        method: 'POST',
        headers: { ...customerHeaders, 'Idempotency-Key': 'test-order-1' },
        body: JSON.stringify({ restaurant_id: actors.restaurants[0].id,
            total: 250, pickup: near,
            delivery: { lat: near.lat + 0.01, lng: near.lng + 0.01 } })
    };
    const responses = await Promise.all([
        fetch(base + '/api/orders', options),
        fetch(base + '/api/orders', options)
    ]);
    const [first, second] = await Promise.all(responses.map(r => r.json()));
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 201]);
    assert.equal(first.id, second.id);
    assert.equal(first.status, 'PLACED');
    console.log('Order creation and idempotency passed');

    const url = base + '/api/orders/' + first.id;
    const order = await fetch(url, { headers: customerHeaders });
    assert.equal(order.status, 200);
    assert.equal((await order.json()).id, first.id);
    assert.equal((await fetch(url, { headers: riderHeaders })).status, 403);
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
        id: crypto.randomUUID(), type: 'payment.succeeded',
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
    const paid = await fetch(url, { headers: customerHeaders }).then(r => r.json());
    assert.equal(paid.paid, true);
    console.log('Payment signature and replay tests passed');

    assert.equal((await setStatus('ACCEPTED')).status, 200);
    assert.equal((await setStatus('READY')).status, 200);
    assert.equal((await setStatus('ACCEPTED')).status, 409);
    console.log('Order state machine tests passed');

    const offersUrl = base + '/api/riders/' + rider.id + '/offers';
    let offer;
    for (let i = 0; i < 20; i++) {
        const data = await fetch(offersUrl, { headers: riderHeaders }).then(r => r.json());
        offer = data.offers.find(o => o.order_id === first.id);
        if (offer) break;
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    assert.ok(offer, 'No dispatch offer received');
    const acceptUrl = offersUrl + '/' + offer.offer_id + '/accept';
    const accept = () => fetch(acceptUrl, { method: 'POST', headers: riderHeaders });
    const results = await Promise.all([accept(), accept()]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    const assigned = await fetch(url, { headers: customerHeaders }).then(r => r.json());
    assert.equal(assigned.rider_id, rider.id);
    console.log('Dispatch and duplicate acceptance tests passed');
    const stream = await fetch(url + '/track', {
        headers: customerHeaders, signal: AbortSignal.timeout(10000)
    });
    assert.equal(stream.status, 200);
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    async function readUpdate() {
        while (true) {
            const end = buffer.indexOf('\n\n');
            if (end >= 0) {
                const frame = buffer.slice(0, end);
                buffer = buffer.slice(end + 2);
                if (frame.startsWith('data: ')) return JSON.parse(frame.slice(6));
                continue;
            }
            const chunk = await reader.read();
            assert.equal(chunk.done, false);
            buffer += decoder.decode(chunk.value, { stream: true });
        }
    }
    const initial = await readUpdate();
    assert.equal(initial.location.lat, near.lat);
    assert.ok(Number.isFinite(initial.eta_minutes));
    const moved = { lat: near.lat + 0.005, lng: near.lng + 0.005 };
    const ping = await fetch(base + '/api/riders/' + rider.id + '/location', {
        method: 'POST', headers: riderHeaders, body: JSON.stringify(moved)
    });
    assert.equal(ping.status, 200);
    const update = await readUpdate();
    assert.equal(update.location.lat, moved.lat);
    assert.ok(Number.isFinite(update.eta_minutes));
    await reader.cancel();
    console.log('Live tracking and ETA tests passed');

    for (const status of ['PICKED_UP', 'DELIVERED']) {
        const result = await fetch(url + '/status', {
            method: 'POST', headers: riderHeaders,
            body: JSON.stringify({ status })
        });
        assert.equal(result.status, 200);
    }
    console.log('Pickup and delivery tests passed');
    const support = await fetch(base + '/api/support/ask', {
        method: 'POST', headers: customerHeaders,
        body: JSON.stringify({ order_id: first.id,
            question: 'Where is my order?' })
    });
    assert.equal(support.status, 200);
    const result = await support.json();
    assert.equal(result.status, 'DELIVERED');
    console.log('Support answer:', result.answer);
    console.log('AI source:', result.source);
    assert.equal(result.source, 'gemini');
    console.log('Gemini tool call passed');
}

test().catch(err => { console.error(err); process.exitCode = 1; });