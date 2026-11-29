const express = require('express');
const querystring = require('querystring');
const crypto = require('crypto');

const app = express();
const LASTFM_API_KEY = process.env.LASTFM_API_KEY || '82a251af624ca33e3d59215313af74c2';
const LASTFM_SHARED_SECRET = process.env.LASTFM_SHARED_SECRET;
const LASTFM_OWNER_USER = (process.env.LASTFM_OWNER_USER || 'Vrak_23').toLowerCase();
const LASTFM_SESSION_COOKIE = 'tunetracker_lastfm_session';
const LASTFM_STATE_COOKIE = 'tunetracker_lastfm_state';
const LASTFM_SESSION_MAX_AGE = 7 * 24 * 60 * 60;

function getCookie(req, name) {
    const cookieHeader = req.headers.cookie || '';
    const cookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
    return cookie ? cookie.slice(name.length + 1) : null;
}

function makeCookie(req, name, value, maxAge, path = '/api/lastfm') {
    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps = (forwardedProto || req.protocol).split(',')[0].trim() === 'https';
    return `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=${path}; Max-Age=${maxAge}${isHttps ? '; Secure' : ''}`;
}

function signLastFmSession(username) {
    const payload = Buffer.from(JSON.stringify({
        username,
        expiresAt: Date.now() + LASTFM_SESSION_MAX_AGE * 1000
    })).toString('base64url');
    const signature = crypto.createHmac('sha256', LASTFM_SHARED_SECRET).update(payload).digest('base64url');
    return `${payload}.${signature}`;
}

function readLastFmSession(req) {
    if (!LASTFM_SHARED_SECRET) return null;

    const token = getCookie(req, LASTFM_SESSION_COOKIE);
    if (!token) return null;
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra) return null;

    const expected = crypto.createHmac('sha256', LASTFM_SHARED_SECRET).update(payload).digest();
    let received;
    try {
        received = Buffer.from(signature, 'base64url');
    } catch (error) {
        return null;
    }
    if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;

    try {
        const session = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (typeof session.username !== 'string' || !session.username || session.expiresAt <= Date.now()) return null;
        return session;
    } catch (error) {
        return null;
    }
}

function clearLastFmStateCookie(req, res, extraCookies = []) {
    res.setHeader('Set-Cookie', [
        makeCookie(req, LASTFM_STATE_COOKIE, '', 0),
        ...extraCookies
    ]);
}

function resolveAppBaseUrl(req) {
    if (process.env.APP_BASE_URL) return process.env.APP_BASE_URL;
    const host = req.headers.host;
    if (host) {
        const forwardedProto = req.headers['x-forwarded-proto'];
        const proto = (forwardedProto || req.protocol || 'http').split(',')[0].trim();
        return `${proto}://${host}`;
    }
    return 'https://tunetracker.app';
}

function redirectLastFmError(res, error) {
    res.redirect(303, `/?lastfm_error=${encodeURIComponent(error)}`);
}

app.get('/api/lastfm/login', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!LASTFM_SHARED_SECRET) {
        return redirectLastFmError(res, 'configuration');
    }

    const state = crypto.randomBytes(32).toString('hex');
    const callbackUrl = new URL('/api/lastfm/callback', resolveAppBaseUrl(req));
    callbackUrl.searchParams.set('state', state);

    const authUrl = new URL('https://www.last.fm/api/auth/');
    authUrl.searchParams.set('api_key', LASTFM_API_KEY);
    authUrl.searchParams.set('cb', callbackUrl.toString());

    res.setHeader('Set-Cookie', makeCookie(req, LASTFM_STATE_COOKIE, state, 10 * 60));
    res.redirect(302, authUrl.toString());
});

app.get('/api/lastfm/callback', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');

    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const expectedState = getCookie(req, LASTFM_STATE_COOKIE);
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    if (!LASTFM_SHARED_SECRET || !state || !expectedState || state !== expectedState || !token) {
        clearLastFmStateCookie(req, res);
        return redirectLastFmError(res, 'authorization');
    }

    const params = {
        api_key: LASTFM_API_KEY,
        method: 'auth.getSession',
        token
    };
    const apiSignature = crypto.createHash('md5')
        .update(`${Object.keys(params).sort().map(key => `${key}${params[key]}`).join('')}${LASTFM_SHARED_SECRET}`)
        .digest('hex');
    const sessionUrl = new URL('https://ws.audioscrobbler.com/2.0/');
    for (const [key, value] of Object.entries({ ...params, api_sig: apiSignature, format: 'json' })) {
        sessionUrl.searchParams.set(key, value);
    }

    try {
        const sessionResponse = await fetch(sessionUrl);
        if (!sessionResponse.ok) throw new Error(`Last.fm returned HTTP ${sessionResponse.status}`);
        const sessionData = await sessionResponse.json();
        const username = sessionData?.session?.name;
        if (sessionData?.error || typeof username !== 'string' || !username.trim()) {
            clearLastFmStateCookie(req, res);
            return redirectLastFmError(res, 'authorization');
        }

        const sessionCookie = makeCookie(req, LASTFM_SESSION_COOKIE, signLastFmSession(username.trim()), LASTFM_SESSION_MAX_AGE);
        clearLastFmStateCookie(req, res, [sessionCookie]);
        res.redirect(303, '/?lastfm_login=1');
    } catch (error) {
        console.error('Error verificando autenticación de Last.fm:', error.message);
        clearLastFmStateCookie(req, res);
        redirectLastFmError(res, 'verification');
    }
});

app.get('/api/lastfm/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = readLastFmSession(req);
    res.json({
        user: session?.username || null,
        isOwner: session?.username.toLowerCase() === LASTFM_OWNER_USER
    });
});

app.delete('/api/lastfm/session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', makeCookie(req, LASTFM_SESSION_COOKIE, '', 0));
    res.status(204).end();
});

app.get('/callback', (req, res) => {
    res.redirect('/?' + querystring.stringify(req.query));
});

app.get('/api/firebase-config', (req, res) => {
    res.setHeader('Cache-Control', 's-maxage=3600, stale-while-revalidate');
    res.json({
        apiKey: process.env.FIREBASE_API_KEY || ['AIzaSy', 'AOpwrpf4CUZ9mbQv', '75xkqDO5DFvqaw4QE'].join(''),
        authDomain: 'spotitracker-87628.firebaseapp.com',
        projectId: 'spotitracker-87628',
        storageBucket: 'spotitracker-87628.firebasestorage.app',
        messagingSenderId: '238554343121',
        appId: '1:238554343121:web:9e79d1dbb285826ce287f0',
        measurementId: 'G-FGECCQ5YVV'
    });
});

// Cache de token de aplicación para Spotify Client Credentials (sin login de usuario)
let spotifyAppTokenCache = { token: null, expiresAt: 0 };

async function getSpotifyAppToken() {
    const now = Date.now();
    if (spotifyAppTokenCache.token && spotifyAppTokenCache.expiresAt > now + 60000) {
        return spotifyAppTokenCache.token;
    }
    const clientId = process.env.SPOTIFY_CLIENT_ID || '78c1217f07404df7b95cceb3e7cc6657';
    const clientSecret = process.env.SPOTIFY_CLIENT_SECRET || 'c4f4de78150c4f5f82c80bbb065160a2';
    if (!clientId || !clientSecret) return null;

    try {
        const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        const res = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: {
                'Authorization': `Basic ${authHeader}`,
                'Content-Type': 'application/x-www-form-urlencoded'
            },
            body: 'grant_type=client_credentials'
        });
        if (res.ok) {
            const data = await res.json();
            spotifyAppTokenCache = {
                token: data.access_token,
                expiresAt: now + (data.expires_in * 1000)
            };
            return spotifyAppTokenCache.token;
        }
    } catch (e) {
        console.error('Error al renovar Spotify App Token:', e.message);
    }
    return null;
}

async function searchSpotifyArtwork(type, name, artist) {
    const token = await getSpotifyAppToken();
    if (!token) return null;

    try {
        let q = name;
        if (type === 'track') {
            q = artist ? `track:${name} artist:${artist}` : name;
        } else if (type === 'album') {
            q = artist ? `album:${name} artist:${artist}` : name;
        } else if (type === 'artist') {
            q = name;
        }

        let res = await fetch(`https://api.spotify.com/v1/search?q=${encodeURIComponent(q)}&type=${type}&limit=1`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        if (res.ok) {
            const data = await res.json();
            let img = null;
            if (type === 'track') img = data.tracks?.items?.[0]?.album?.images?.[0]?.url || data.tracks?.items?.[0]?.album?.images?.[1]?.url;
            else if (type === 'artist') img = data.artists?.items?.[0]?.images?.[0]?.url || data.artists?.items?.[0]?.images?.[1]?.url;
            else if (type === 'album') img = data.albums?.items?.[0]?.images?.[0]?.url || data.albums?.items?.[0]?.images?.[1]?.url;
            if (img) return img;
        }

        // Respaldo de búsqueda libre si la búsqueda inicial con prefijo no devolvió nada
        if (type !== 'artist' && artist) {
            const fallbackQ = `${name} ${artist}`.trim();
            const fbRes = await fetch(`https://api.spotify.com/v1/search?q=${encodeURIComponent(fallbackQ)}&type=${type}&limit=1`, {
                headers: { 'Authorization': `Bearer ${token}` }
            });
            if (fbRes.ok) {
                const fbData = await fbRes.json();
                if (type === 'track') return fbData.tracks?.items?.[0]?.album?.images?.[0]?.url || fbData.tracks?.items?.[0]?.album?.images?.[1]?.url || null;
                if (type === 'album') return fbData.albums?.items?.[0]?.images?.[0]?.url || fbData.albums?.items?.[0]?.images?.[1]?.url || null;
            }
        }
    } catch (e) {
        console.error('Error buscando artwork en Spotify:', e.message);
    }
    return null;
}

// Endpoint universal de carátulas y fotos de artistas (Exclusivo Spotify sin login + Last.fm + CDN cache)
app.get('/api/artwork', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const { type, name, artist } = req.query;
    // Para artistas: 24h de caché CDN para reflejar cambios de foto de perfil en Spotify; para tracks/álbumes: 7 días
    const maxAge = type === 'artist' ? 86400 : 604800;
    res.setHeader('Cache-Control', `s-maxage=${maxAge}, stale-while-revalidate=86400`);
    if (!name) return res.status(400).json({ url: null });

    const LASTFM_KEY = process.env.LASTFM_API_KEY || '82a251af624ca33e3d59215313af74c2';

    const extractLastFmImg = (images) => {
        if (!Array.isArray(images) || images.length === 0) return null;
        const rev = [...images].reverse();
        for (const img of rev) {
            const url = img?.['#text'];
            if (url && typeof url === 'string' && url.startsWith('http') && !url.includes('2a96cbd8b46e442fc41c2b86b821562f.png')) {
                return url;
            }
        }
        return null;
    };

    try {
        // 1. PRIORIDAD: Spotify oficial (HD 640x640 y fotos de artista sin requerir login de usuario)
        const spImg = await searchSpotifyArtwork(type, name, artist);
        if (spImg) {
            return res.json({ url: spImg });
        }

        // 2. RESPALDO: Last.fm
        if (type === 'artist') {
            try {
                const lfRes = await fetch(`https://ws.audioscrobbler.com/2.0/?method=artist.getinfo&artist=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}&format=json`);
                if (lfRes.ok) {
                    const lfData = await lfRes.json();
                    const lfImg = extractLastFmImg(lfData?.artist?.image);
                    if (lfImg) return res.json({ url: lfImg });
                }
            } catch (e) {}
        } else if (type === 'album') {
            try {
                if (artist) {
                    const lfRes = await fetch(`https://ws.audioscrobbler.com/2.0/?method=album.getinfo&artist=${encodeURIComponent(artist)}&album=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}&format=json`);
                    if (lfRes.ok) {
                        const lfData = await lfRes.json();
                        const lfImg = extractLastFmImg(lfData?.album?.image);
                        if (lfImg) return res.json({ url: lfImg });
                    }
                }
                const lfSearch = await fetch(`https://ws.audioscrobbler.com/2.0/?method=album.search&album=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}&limit=1&format=json`);
                if (lfSearch.ok) {
                    const lfData = await lfSearch.json();
                    const lfImg = extractLastFmImg(lfData?.results?.albummatches?.album?.[0]?.image);
                    if (lfImg) return res.json({ url: lfImg });
                }
            } catch (e) {}
        } else {
            // Track
            try {
                if (artist) {
                    const lfRes = await fetch(`https://ws.audioscrobbler.com/2.0/?method=track.getinfo&artist=${encodeURIComponent(artist)}&track=${encodeURIComponent(name)}&api_key=${LASTFM_KEY}&format=json`);
                    if (lfRes.ok) {
                        const lfData = await lfRes.json();
                        const lfImg = extractLastFmImg(lfData?.track?.album?.image);
                        if (lfImg) return res.json({ url: lfImg });
                    }
                }
            } catch (e) {}
        }
    } catch (err) {
        console.error('Error al resolver artwork:', err.message);
    }

    return res.json({ url: null });
});

module.exports = app;
