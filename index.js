require('dotenv').config();
const express = require('express');
const app = express();

app.use('/api/payments', require('./payments'));
app.use(express.json());
app.use('/api/eval', require('./eval'));
app.use('/api/orders', require('./orders'));

app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
    console.log(`Server running on port ${port}`);
});