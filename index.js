require('dotenv').config();
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const { pool, redis } = require('./db');
const fs = require('node:fs');
const path = require('node:path');
const { startDispatch } = require('./dispatch');
const app = express();
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.get('/', (req, res) => res.redirect('/docs'));
const swaggerUi = require('swagger-ui-express');
const openapi = require('./openapi');
app.get('/openapi.json', (req, res) => res.json(openapi));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));
const limiterOptions = { windowMs: 60 * 1000, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many requests' } };
app.use('/api/eval', rateLimit({ ...limiterOptions, limit: 60 }));
app.use('/api/support', rateLimit({ ...limiterOptions, limit: 30 }));

app.use('/api/payments', require('./payments'));
app.use(express.json());
app.use('/api/eval', require('./eval'));
app.use('/api/orders', require('./orders'));
app.use('/api/orders', require('./tracking'));
app.use('/api/riders', require('./riders'));
app.use('/api/support', require('./support'));

app.get('/health', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        await redis.ping();
        res.json({ status: 'ok', database: 'up', redis: 'up' });
    } catch (err) {
        res.status(503).json({ status: 'unavailable' });
    }
});

app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON' });
    }
    if (err.status === 413) {
        return res.status(413).json({ error: 'Request too large' });
    }
    console.error(err.message);
    res.status(500).json({ error: 'Internal server error' });
});

async function start() {
    await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
    await redis.connect();
    const port = process.env.PORT || 3000;
    app.listen(port, () => {
        console.log(`Server running on port ${port}`);
        startDispatch();
    });
}
start().catch(err => {
    console.error(err.message);
    process.exit(1);
});