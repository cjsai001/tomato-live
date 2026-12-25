const express = require('express');
const { pool, redis } = require('./db');
const { authenticate } = require('./auth');
const router = express.Router();

async function getOrder(orderId) {
    const result = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
    return result.rows[0];
}

async function getRiderLocation(order) {
    if (!order.rider_id) return null;
    const raw = await redis.get('rider:location:' + order.rider_id);
    return raw ? JSON.parse(raw) : null;
}

function classifyDelay(order, location) {
    if (['DELIVERED', 'CANCELLED'].includes(order.status)) return 'NONE';
    if (!order.paid) return 'PAYMENT_PENDING';
    if (order.status === 'PLACED') return 'RESTAURANT_ACCEPTANCE_PENDING';
    if (order.status === 'ACCEPTED') return 'FOOD_PREPARATION';
    if (!order.rider_id) return 'RIDER_ASSIGNMENT_PENDING';
    if (!location) return 'RIDER_LOCATION_UNAVAILABLE';
    return 'NO_CONFIRMED_DELAY';
}

async function chooseTool(question) {
    const fallback = /late|delay|why/i.test(question) ? 'delay' : 'status';
    if (!process.env.GEMINI_API_KEY) return { intent: fallback, source: 'fallback' };
    try {
        const response = await fetch('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: 'Bearer ' + process.env.GEMINI_API_KEY
            },
            body: JSON.stringify({
                model: process.env.GEMINI_MODEL,
                messages: [
                    { role: 'system', content: 'Call lookup_order with intent status or delay. Never invent an order status.' },
                    { role: 'user', content: question }
                ],
                tools: [{ type: 'function', function: {
                    name: 'lookup_order',
                    description: 'Read live order status or diagnose delay',
                    parameters: { type: 'object', properties: {
                        intent: { type: 'string', enum: ['status', 'delay'] }
                    }, required: ['intent'] }
                }}],
                tool_choice: 'auto'
            }),
            signal: AbortSignal.timeout(10000)
        });
        if (!response.ok) throw new Error('Gemini HTTP ' + response.status);
        const data = await response.json();
        const call = data.choices?.[0]?.message?.tool_calls?.[0]?.function;
        if (call?.name !== 'lookup_order') throw new Error('No valid tool call');
        const args = JSON.parse(call.arguments);
        if (!['status', 'delay'].includes(args.intent)) throw new Error('Invalid intent');
        return { intent: args.intent, source: 'gemini' };
    } catch (err) {
        console.error('Support AI:', err.message);
        return { intent: fallback, source: 'fallback' };
    }
}

router.post('/ask', authenticate, async (req, res) => {
    const { order_id, question } = req.body || {};
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuid.test(order_id || '') || typeof question !== 'string' ||
        !question.trim() || question.length > 500) {
        return res.status(400).json({ error: 'Invalid support question' });
    }
    try {
        const order = await getOrder(order_id);
        if (!order) return res.status(404).json({ error: 'Order not found' });
        if (req.user.role !== 'admin' &&
            !(req.user.role === 'customer' && req.user.id === order.customer_id)) {
            return res.status(403).json({ error: 'Access denied' });
        }
        const location = await getRiderLocation(order);
        const reason = classifyDelay(order, location);
        const status = order.status.replaceAll('_', ' ').toLowerCase();
        const chosen = await chooseTool(question);
        const answer = chosen.intent === 'delay'
            ? `Your order is ${status}. Current reason: ${reason.replaceAll('_', ' ').toLowerCase()}.`
            : `Your order is ${status}. ${location ? 'Rider location is available.' : 'No live rider location is available.'}`;
        res.json({ answer, status: order.status, delay_reason: reason, location, source: chosen.source });
    } catch (err) {
        console.error(err.message);
        res.status(500).json({ error: 'Support unavailable' });
    }
});

module.exports = router;