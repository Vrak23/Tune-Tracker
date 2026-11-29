const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

process.env.LASTFM_SHARED_SECRET = 'test-lastfm-shared-secret';
process.env.LASTFM_OWNER_USER = 'Vrak_23';
process.env.APP_BASE_URL = 'https://tunetracker.test';

const app = require('./index');

let server;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
    });
});

function request(path, method = 'GET', headers = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1',
            port: server.address().port,
            path,
            method,
            headers
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString()
            }));
        });
        req.on('error', reject);
        req.end();
    });
}

function cookieValues(response) {
    const cookies = response.headers['set-cookie'];
    return Array.isArray(cookies) ? cookies : [cookies];
}

function signSession(username, expiresAt) {
    const payload = Buffer.from(JSON.stringify({ username, expiresAt })).toString('base64url');
    const signature = crypto.createHmac('sha256', process.env.LASTFM_SHARED_SECRET)
        .update(payload)
        .digest('base64url');
    return `${payload}.${signature}`;
}

test('Last.fm OAuth requires state and issues a signed, revocable session', async () => {
    const login = await request('/api/lastfm/login');
    assert.equal(login.status, 302);

    const authUrl = new URL(login.headers.location);
    assert.equal(authUrl.origin, 'https://www.last.fm');
    assert.equal(authUrl.pathname, '/api/auth/');
    const callbackUrl = new URL(authUrl.searchParams.get('cb'));
    assert.equal(callbackUrl.origin, 'https://tunetracker.test');
    assert.equal(callbackUrl.pathname, '/api/lastfm/callback');

    const state = callbackUrl.searchParams.get('state');
    const stateCookie = cookieValues(login)
        .find(cookie => cookie.startsWith('tunetracker_lastfm_state='))
        .split(';')[0];

    const rejectedCallback = await request(
        `/api/lastfm/callback?state=incorrect&token=test-token`,
        'GET',
        { cookie: stateCookie }
    );
    assert.equal(rejectedCallback.status, 303);
    assert.equal(new URL(rejectedCallback.headers.location, 'https://tunetracker.test').searchParams.get('lastfm_error'), 'authorization');

    const originalFetch = global.fetch;
    global.fetch = async input => {
        const exchangeUrl = new URL(input);
        assert.equal(exchangeUrl.searchParams.get('method'), 'auth.getSession');
        assert.equal(exchangeUrl.searchParams.get('token'), 'test-token');
        const params = {
            api_key: exchangeUrl.searchParams.get('api_key'),
            method: 'auth.getSession',
            token: 'test-token'
        };
        const expectedSignature = crypto.createHash('md5')
            .update(`${Object.keys(params).sort().map(key => `${key}${params[key]}`).join('')}${process.env.LASTFM_SHARED_SECRET}`)
            .digest('hex');
        assert.equal(exchangeUrl.searchParams.get('api_sig'), expectedSignature);
        return { ok: true, json: async () => ({ session: { name: 'test_listener' } }) };
    };

    try {
        const callback = await request(
            `/api/lastfm/callback?state=${encodeURIComponent(state)}&token=test-token`,
            'GET',
            { cookie: stateCookie }
        );
        assert.equal(callback.status, 303);
        assert.equal(callback.headers.location, '/?lastfm_login=1');

        const sessionCookie = cookieValues(callback)
            .find(cookie => cookie.startsWith('tunetracker_lastfm_session='))
            .split(';')[0];
        const session = await request('/api/lastfm/session', 'GET', { cookie: sessionCookie });
        assert.deepEqual(JSON.parse(session.body), { user: 'test_listener', isOwner: false });

        const ownerCookie = `tunetracker_lastfm_session=${signSession('Vrak_23', Date.now() + 60_000)}`;
        const ownerSession = await request('/api/lastfm/session', 'GET', { cookie: ownerCookie });
        assert.deepEqual(JSON.parse(ownerSession.body), { user: 'Vrak_23', isOwner: true });

        const invalidCookie = `tunetracker_lastfm_session=${signSession('Vrak_23', Date.now() - 1)}.invalid`;
        const invalidSession = await request('/api/lastfm/session', 'GET', { cookie: invalidCookie });
        assert.deepEqual(JSON.parse(invalidSession.body), { user: null, isOwner: false });

        const logout = await request('/api/lastfm/session', 'DELETE', { cookie: sessionCookie });
        assert.equal(logout.status, 204);
        assert.ok(cookieValues(logout).some(cookie => cookie.startsWith('tunetracker_lastfm_session=') && cookie.includes('Max-Age=0')));
    } finally {
        global.fetch = originalFetch;
    }
});

test('Last.fm OAuth derives callback origin from Host header when APP_BASE_URL is unset', async () => {
    const previousBaseUrl = process.env.APP_BASE_URL;
    delete process.env.APP_BASE_URL;
    try {
        const login = await request('/api/lastfm/login', 'GET', {
            host: 'localhost:3000',
            'x-forwarded-proto': 'http'
        });
        assert.equal(login.status, 302);
        const authUrl = new URL(login.headers.location);
        const callbackUrl = new URL(authUrl.searchParams.get('cb'));
        assert.equal(callbackUrl.origin, 'http://localhost:3000');
        assert.equal(callbackUrl.pathname, '/api/lastfm/callback');
    } finally {
        process.env.APP_BASE_URL = previousBaseUrl;
    }
});
