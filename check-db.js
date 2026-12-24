const { pool, redis } = require('./db');

async function check() {
  try {
    await pool.query('SELECT 1');
    console.log('PostgreSQL connected');

    await redis.connect();
    console.log('Redis:', await redis.ping());
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    if (redis.isOpen) await redis.quit();
    await pool.end();
  }
}

check();