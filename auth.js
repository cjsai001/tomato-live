require('dotenv').config();
const jwt = require('jsonwebtoken');

function createToken(actor) {
    return jwt.sign(
        { id: actor.id, role: actor.role },
        process.env.JWT_SECRET,
        { algorithm: 'HS256', expiresIn: '24h' }
    );
}

function authenticate(req, res, next) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Token required' });
    }
    try {
        req.user = jwt.verify(header.slice(7), process.env.JWT_SECRET, {
            algorithms: ['HS256']
        });
    } catch (err) {
        return res.status(401).json({ error: 'Invalid token' });
    }
    next();
}

function requireRole(...roles) {
    return (req, res, next) => {
        if (!req.user || !roles.includes(req.user.role)) {
            return res.status(403).json({ error: 'Access denied' });
        }
        next();
    };
}

module.exports = { createToken, authenticate, requireRole };