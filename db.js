require('dotenv').config();
const { Pool } = require('pg');
const { createClient } = require('redis');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: 5432,
  user: 'tomato',
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME || 'tomato'
});

const redis = createClient({
  url: process.env.REDIS_URL || 'redis://localhost:6379'
});

redis.on('error', err => console.error('Redis error:', err.message));

module.exports = { pool, redis };