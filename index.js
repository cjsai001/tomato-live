require('dotenv').config();
const express = require('express');
const { redis } = require('./db');
const { startDispatch } = require('./dispatch');
const app = express();
const swaggerUi = require('swagger-ui-express');
const openapi = require('./openapi');
app.get('/openapi.json', (req, res) => res.json(openapi));
app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapi));

app.use('/api/payments', require('./payments'));
app.use(express.json());
app.use('/api/eval', require('./eval'));
app.use('/api/orders', require('./orders'));
app.use('/api/orders', require('./tracking'));
app.use('/api/riders', require('./riders'));
app.use('/api/support', require('./support'));

app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
});

async function start() {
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