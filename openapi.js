const ref = name => ({ $ref: '#/components/schemas/' + name });
const json = schema => ({ 'application/json': { schema } });
const body = schema => ({ required: true, content: json(schema) });
const response = (description, schema) => ({ description, content: json(schema) });
const id = name => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } });
const errors = Object.fromEntries([400, 401, 403, 404, 409, 500].map(code =>
    [code, response('Request failed', ref('Error'))]));
const success = schema => ({ 200: response('Success', schema), ...errors });
const object = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const text = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const number = { type: 'number' };
const integer = { type: 'integer' };
const statuses = { type: 'string', enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] };
const actor = object({ id: uuid, token: text });
const ok = object({ success: { type: 'boolean' } });

module.exports = {
    openapi: '3.0.3',
    info: { title: 'Tomato Live API', version: '1.0.0',
        description: 'Food order dispatch, rider tracking and grounded order support.' },
    servers: [{ url: '/' }],
    security: [{ bearerAuth: [] }],
    components: {
        securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        schemas: {
            Error: object({ error: text }),
            Point: object({ lat: { ...number, minimum: -85, maximum: 85 }, lng: { ...number, minimum: -180, maximum: 180 } }),
            Order: object({ id: uuid, status: statuses, total: number,
                customer_id: uuid, restaurant_id: uuid, rider_id: { ...uuid, nullable: true },
                paid: { type: 'boolean' } }, ['id', 'status', 'total']),
            Actor: actor,
            Rider: object({ id: uuid, token: text, capacity: integer }),
            Offer: object({ offer_id: uuid, order_id: uuid })
        }
    },
    paths: {
        '/health': { get: { summary: 'Health check', security: [], responses: { 200: response('OK', object({ status: text })) } } },
        '/api/eval/actors': { post: {
            summary: 'Create synthetic evaluation actors', security: [],
            requestBody: body(object({ riders: integer, restaurants: integer, customers: integer,
                near: ref('Point'), rider_capacity: { ...integer, default: 2 } }, ['riders', 'restaurants', 'customers', 'near'])),
            responses: success(object({ riders: { type: 'array', items: ref('Rider') },
                restaurants: { type: 'array', items: ref('Actor') }, customers: { type: 'array', items: ref('Actor') } }))
        } },
        '/api/orders': { post: {
            summary: 'Create an idempotent order (customer)',
            parameters: [{ name: 'Idempotency-Key', in: 'header', required: true, schema: text }],
            requestBody: body(object({ restaurant_id: uuid, total: number, pickup: ref('Point'), delivery: ref('Point') })),
            responses: { ...success(ref('Order')), 201: response('Created', ref('Order')) }
        } },
        '/api/orders/{id}': { get: {
            summary: 'Get an authorized order', parameters: [id('id')], responses: success(ref('Order'))
        } },
        '/api/orders/{id}/status': { post: {
            summary: 'Apply a legal status transition', parameters: [id('id')],
            requestBody: body(object({ status: statuses })), responses: success(ref('Order'))
        } },
        '/api/riders/{id}/location': { post: {
            summary: 'Update rider coordinates', parameters: [id('id')],
            requestBody: body(ref('Point')), responses: success(ok)
        } },
        '/api/riders/{id}/offers': { get: {
            summary: 'List active rider offers', parameters: [id('id')],
            responses: success(object({ offers: { type: 'array', items: ref('Offer') } }))
        } },
        '/api/riders/{id}/offers/{offerId}/accept': { post: {
            summary: 'Accept a pending offer before expiry', parameters: [id('id'), id('offerId')],
            responses: success(object({ success: { type: 'boolean' }, order_id: uuid }))
        } },
        '/api/orders/{id}/track': { get: {
            summary: 'Stream live tracking and ETA over SSE', parameters: [id('id')],
            responses: { ...errors, 200: { description: 'Server-sent events', content: {
                'text/event-stream': { schema: text, example: 'data: {"status":"READY","rider_id":null,"location":null,"eta_minutes":null}\n\n' }
            } } }
        } },
        '/api/payments/webhook': { post: {
            summary: 'Process a signed mock payment', security: [],
            parameters: [{ name: 'X-Signature', in: 'header', required: true, schema: text }],
            requestBody: body(object({ id: text, type: { type: 'string', enum: ['payment.succeeded'] },
                data: object({ order_id: uuid, amount: number }) })), responses: success(ok)
        } },
        '/api/support/ask': { post: {
            summary: 'Ask about order status or delay',
            requestBody: body(object({ order_id: uuid, question: { ...text, example: 'Where is my order?' } })),
            responses: success(object({ answer: text, status: statuses, delay_reason: text, source: text,
                location: { type: 'object', nullable: true } }))
        } }
    }
};