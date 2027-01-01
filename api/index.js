const express = require('express');
const querystring = require('querystring');
const crypto = require('crypto');
const {
    LISTENS_START_YMD,
    UNIFIED_HISTORY_END_YMD,
    getDefaultRangeForPlaylist,
    computeStreamsForTracks,
    loadUnifiedHistory,
    loadTidalEstimates,
    fetchStreamsInRange,
    isValidYmd
} = require('./streams');

const app = express();
app.use(express.json({ limit: '2mb' }));

const SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || 'https://znbihwazambtwjwizmsn.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const SUPABASE_ANON_FALLBACK = process.env.SUPABASE_ANON_KEY || 'sb_publishable_C7JjbD4TMFzBGysYO835GQ_s1rRzvm-';
const OWNER_USER_ID = process.env.LASTFM_OWNER_USER || 'Vrak_23';
const LASTFM_API_KEY = process.env.LASTFM_API_KEY || '82a251af624ca33e3d59215313af74c2';
const LASTFM_SHARED_SECRET = process.env.LASTFM_SHARED_SECRET;
const LASTFM_OWNER_USER = (process.env.LASTFM_OWNER_USER || 'Vrak_23').toLowerCase();
const OWNER_COOKIE_NAME = 'tunetracker_owner_session';
const LASTFM_SESSION_COOKIE = 'tunetracker_lastfm_session';
const LASTFM_STATE_COOKIE = 'tunetracker_lastfm_state';
const LASTFM_SESSION_MAX_AGE = 7 * 24 * 60 * 60;

function getOwnerSessionSecret() {
    return LASTFM_SHARED_SECRET || SUPABASE_SERVICE_KEY || process.env.OWNER_SESSION_SECRET || '';
}

function getCookie(req, name) {
    const cookieHeader = req.headers.cookie || '';
    const cookie = cookieHeader.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`));
    if (!cookie) return null;
    try {
        return decodeURIComponent(cookie.slice(name.length + 1));
    } catch {
        return cookie.slice(name.length + 1);
    }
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

function signOwnerSession(username) {
    const secret = getOwnerSessionSecret();
    if (!secret) return null;
    const payload = Buffer.from(JSON.stringify({
        username,
        isOwner: true,
        expiresAt: Date.now() + LASTFM_SESSION_MAX_AGE * 1000
    })).toString('base64url');
    const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
    return `${payload}.${signature}`;
}

function readSignedToken(token, secret) {
    if (!secret || !token) return null;
    const [payload, signature, extra] = token.split('.');
    if (!payload || !signature || extra) return null;

    const expected = crypto.createHmac('sha256', secret).update(payload).digest();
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

function readLastFmSession(req) {
    return readSignedToken(getCookie(req, LASTFM_SESSION_COOKIE), LASTFM_SHARED_SECRET);
}

function readOwnerSession(req) {
    const ownerSess = readSignedToken(getCookie(req, OWNER_COOKIE_NAME), getOwnerSessionSecret());
    if (ownerSess?.isOwner === true) return ownerSess;
    const lfmSess = readLastFmSession(req);
    if (lfmSess?.username?.toLowerCase() === LASTFM_OWNER_USER) {
        return { username: lfmSess.username, isOwner: true, expiresAt: lfmSess.expiresAt };
    }
    return null;
}

function verifyPasswordHashPBKDF2(password, saltHex, expectedHashHex) {
    if (!password || !saltHex || !expectedHashHex) return false;
    try {
        const derived = crypto.pbkdf2Sync(String(password), Buffer.from(saltHex, 'hex'), 100000, 32, 'sha256');
        const expected = Buffer.from(String(expectedHashHex), 'hex');
        if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) {
            return true;
        }
    } catch (e) {}
    return false;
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
        const extraCookies = [sessionCookie];
        if (username.trim().toLowerCase() === LASTFM_OWNER_USER) {
            const ownerToken = signOwnerSession(username.trim());
            if (ownerToken) {
                extraCookies.push(makeCookie(req, OWNER_COOKIE_NAME, ownerToken, LASTFM_SESSION_MAX_AGE, '/api'));
            }
        }
        clearLastFmStateCookie(req, res, extraCookies);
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

// Endpoint universal de carátulas y fotos de artistas (Spotify sin login + respaldo iTunes + CDN cache)
app.get('/api/artwork', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    const { type, name, artist } = req.query;
    // Para artistas: 24h de caché CDN para reflejar cambios de foto de perfil en Spotify; para tracks/álbumes: 7 días
    const maxAge = type === 'artist' ? 86400 : 604800;
    res.setHeader('Cache-Control', `s-maxage=${maxAge}, stale-while-revalidate=86400`);
    if (!name) return res.status(400).json({ url: null });

    try {
        // 1. PRIORIDAD: Spotify oficial (HD 640x640 y fotos de artista sin requerir login de usuario)
        const spImg = await searchSpotifyArtwork(type, name, artist);
        if (spImg) {
            return res.json({ url: spImg });
        }

        // 2. RESPALDO: iTunes Search API (sin API key, reemplaza a Last.fm)
        try {
            const entityMap = {
                artist: 'musicArtist',
                album: 'album',
                track: 'song'
            };
            const entity = entityMap[type] || 'song';
            const term = artist ? `${artist} ${name}` : name;
            const itunesRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=1`);
            if (itunesRes.ok) {
                const itunesData = await itunesRes.json();
                const item = itunesData?.results?.[0];
                const rawUrl = item?.artworkUrl100 || item?.artworkUrl60;
                if (rawUrl) {
                    const hdUrl = rawUrl.replace(/\/\d+x\d+bb\./, '/600x600bb.');
                    return res.json({ url: hdUrl });
                }
            }
        } catch (e) {}
    } catch (err) {
        console.error('Error al resolver artwork:', err.message);
    }

    return res.json({ url: null });
});

// ============================================================================
// MINI-LAST.FM PERSONAL: Spotify API + Supabase Sync
// ============================================================================

async function supabaseAdminFetch(path, options = {}) {
    if (!SUPABASE_SERVICE_KEY) {
        throw new Error('Falta configurar SUPABASE_SERVICE_ROLE_KEY en las variables de entorno.');
    }
    const headers = {
        apikey: SUPABASE_SERVICE_KEY,
        Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
    };
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        ...options,
        headers
    });
    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Supabase error (${res.status}): ${errText}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}

const ownerTokenRefreshLocks = new Map();

async function getOwnerSpotifyAccessToken(userId = OWNER_USER_ID, forceRefresh = false, failedToken = null) {
    const lockKey = userId;
    if (ownerTokenRefreshLocks.has(lockKey)) {
        const activeToken = await ownerTokenRefreshLocks.get(lockKey);
        if (!forceRefresh || !failedToken || activeToken !== failedToken) {
            return activeToken;
        }
    }

    const promise = (async () => {
        const rows = await supabaseAdminFetch(`spotitracker_tokens?user_id=eq.${encodeURIComponent(userId)}&limit=1`);
        const tokenRow = Array.isArray(rows) ? rows[0] : null;
        if (!tokenRow || !tokenRow.refresh_token) {
            throw new Error('No hay refresh_token de Spotify guardado para el dueño.');
        }

        const expiresMs = tokenRow.expires_at ? new Date(tokenRow.expires_at).getTime() : 0;
        const isNotExpired = Boolean(tokenRow.access_token && expiresMs - Date.now() > 60000);
        if (isNotExpired && (!forceRefresh || (failedToken && tokenRow.access_token !== failedToken))) {
            return tokenRow.access_token;
        }

        const clientId = process.env.SPOTIFY_CLIENT_ID || '78c1217f07404df7b95cceb3e7cc6657';
        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: tokenRow.refresh_token,
            client_id: clientId
        });

        const tokenRes = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString()
        });

        if (!tokenRes.ok) {
            const errText = await tokenRes.text();
            if (tokenRes.status === 400 && errText.includes('invalid_grant')) {
                // Comprobar si otra instancia serverless ya rotó el refresh_token en paralelo
                try {
                    const latestRows = await supabaseAdminFetch(`spotitracker_tokens?user_id=eq.${encodeURIComponent(userId)}&limit=1`);
                    const latestRow = Array.isArray(latestRows) ? latestRows[0] : null;
                    if (
                        latestRow &&
                        latestRow.refresh_token &&
                        latestRow.refresh_token !== tokenRow.refresh_token &&
                        latestRow.access_token
                    ) {
                        return latestRow.access_token;
                    }
                    // Si el refresh_token en Supabase sigue siendo el mismo que dio invalid_grant, limpiarlo para reflejar desconexión
                    await supabaseAdminFetch(
                        `spotitracker_tokens?user_id=eq.${encodeURIComponent(userId)}&refresh_token=eq.${encodeURIComponent(tokenRow.refresh_token)}`,
                        {
                            method: 'PATCH',
                            body: JSON.stringify({
                                access_token: null,
                                refresh_token: null,
                                expires_at: null,
                                updated_at: new Date().toISOString()
                            })
                        }
                    );
                } catch (_) {}
            }
            throw new Error(`Error renovando token de Spotify (${tokenRes.status}): ${errText}`);
        }

        const data = await tokenRes.json();
        const newExpiresAt = new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString();

        await supabaseAdminFetch(`spotitracker_tokens?user_id=eq.${encodeURIComponent(userId)}`, {
            method: 'PATCH',
            body: JSON.stringify({
                access_token: data.access_token,
                refresh_token: data.refresh_token || tokenRow.refresh_token,
                expires_at: newExpiresAt,
                updated_at: new Date().toISOString()
            })
        });

        return data.access_token;
    })();

    ownerTokenRefreshLocks.set(lockKey, promise);
    try {
        return await promise;
    } finally {
        ownerTokenRefreshLocks.delete(lockKey);
    }
}

async function spotifyOwnerFetch(url, userId = OWNER_USER_ID) {
    let accessToken = await getOwnerSpotifyAccessToken(userId, false);
    let res = await fetch(url, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (res.status === 401) {
        accessToken = await getOwnerSpotifyAccessToken(userId, true, accessToken);
        res = await fetch(url, {
            headers: { Authorization: `Bearer ${accessToken}` }
        });
    }
    return res;
}

// Estado de conexión de Spotify en backend (sin exponer tokens)
app.get('/api/spotify-status', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    try {
        const rows = await supabaseAdminFetch(
            `spotitracker_tokens?user_id=eq.${encodeURIComponent(OWNER_USER_ID)}&select=refresh_token,expires_at,updated_at&limit=1`
        );
        const tokenRow = Array.isArray(rows) ? rows[0] : null;
        return res.json({
            connected: Boolean(tokenRow && tokenRow.refresh_token),
            expires_at: tokenRow?.expires_at || null,
            updated_at: tokenRow?.updated_at || null
        });
    } catch (err) {
        return res.status(500).json({ connected: false, error: err.message });
    }
});

// Obtener access_token vigente del dueño desde el backend (única fuente de verdad para PKCE rotativo)
app.get('/api/spotify-token', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = readOwnerSession(req);
    if (!session || !session.isOwner) {
        return res.status(401).json({ ok: false, error: 'Sesión de administrador requerida.' });
    }

    try {
        const forceRefresh = req.query.force === '1';
        const accessToken = await getOwnerSpotifyAccessToken(OWNER_USER_ID, forceRefresh);
        const rows = await supabaseAdminFetch(
            `spotitracker_tokens?user_id=eq.${encodeURIComponent(OWNER_USER_ID)}&select=expires_at&limit=1`
        );
        const tokenRow = Array.isArray(rows) ? rows[0] : null;
        return res.json({
            ok: true,
            connected: true,
            access_token: accessToken,
            expires_at: tokenRow?.expires_at || null
        });
    } catch (err) {
        return res.json({
            ok: false,
            connected: false,
            access_token: null,
            error: err.message
        });
    }
});

// Guardar refresh_token de Spotify del dueño desde el frontend (OAuth PKCE)
app.post('/api/spotify-token', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    try {
        const { refresh_token, access_token, expires_in, user_id } = req.body || {};
        if (!refresh_token) {
            return res.status(400).json({ ok: false, error: 'Falta refresh_token' });
        }
        const targetUser = user_id || OWNER_USER_ID;
        const expiresAt = expires_in
            ? new Date(Date.now() + Number(expires_in) * 1000).toISOString()
            : null;

        await supabaseAdminFetch('spotitracker_tokens?on_conflict=user_id', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify({
                user_id: targetUser,
                refresh_token,
                access_token: access_token || null,
                expires_at: expiresAt,
                updated_at: new Date().toISOString()
            })
        });

        return res.json({ ok: true });
    } catch (err) {
        console.error('Error guardando token de Spotify:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

function normalizeListenKey(trackName, artistName) {
    const norm = (s) => String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');
    return `${norm(trackName)}:::${norm(artistName)}`;
}

function computeEffectivePairWindowMs(durA, durB, maxWindowMs = 60000) {
    const singleWindow = (dur) => {
        const d = Number(dur || 0);
        if (d > 0 && d < 60000) {
            return Math.min(maxWindowMs, Math.max(25000, d - 5000));
        }
        return Math.min(maxWindowMs, Math.max(35000, Math.floor((d || 120000) * 0.5)));
    };
    return Math.min(singleWindow(durA), singleWindow(durB));
}

async function filterNonDuplicateListens(rows, userId = OWNER_USER_ID, windowMs = 60000) {
    if (!Array.isArray(rows) || rows.length === 0) return [];
    const timestamps = rows.map(r => new Date(r.played_at).getTime()).filter(Number.isFinite);
    if (timestamps.length === 0) return [];

    const minIso = new Date(Math.min(...timestamps) - windowMs).toISOString();
    const maxIso = new Date(Math.max(...timestamps) + windowMs).toISOString();

    let existing = [];
    try {
        existing = await supabaseAdminFetch(
            `spotitracker_listens?user_id=eq.${encodeURIComponent(userId)}&played_at=gte.${encodeURIComponent(minIso)}&played_at=lte.${encodeURIComponent(maxIso)}&select=id,played_at,track_name,artist_name,duration_ms&limit=500`
        ) || [];
    } catch (e) {
        console.warn('No se pudo consultar duplicados previos en Supabase:', e.message);
    }

    const existingBuckets = existing.map(e => ({
        key: normalizeListenKey(e.track_name, e.artist_name),
        ms: new Date(e.played_at).getTime(),
        durationMs: Number(e.duration_ms || 0)
    }));

    const kept = [];
    for (const row of rows) {
        const key = normalizeListenKey(row.track_name, row.artist_name);
        const rowMs = new Date(row.played_at).getTime();
        if (!Number.isFinite(rowMs)) continue;
        const rowDur = Number(row.duration_ms || 0);
        const isDup = existingBuckets.some(ex => {
            if (ex.key !== key) return false;
            const pairWindow = computeEffectivePairWindowMs(rowDur, ex.durationMs, windowMs);
            return Math.abs(ex.ms - rowMs) <= pairWindow;
        });
        if (!isDup) {
            kept.push(row);
            existingBuckets.push({ key, ms: rowMs, durationMs: rowDur });
        }
    }
    return kept;
}

async function cleanupConcurrentDuplicateListens(insertedRows, userId = OWNER_USER_ID, windowMs = 60000) {
    if (!Array.isArray(insertedRows) || insertedRows.length === 0) return [];
    const insertedWithIds = insertedRows.filter(r => r && r.id != null);
    if (insertedWithIds.length === 0) return insertedRows;

    const timestamps = insertedWithIds.map(r => new Date(r.played_at).getTime()).filter(Number.isFinite);
    if (timestamps.length === 0) return insertedRows;

    const minIso = new Date(Math.min(...timestamps) - windowMs).toISOString();
    const maxIso = new Date(Math.max(...timestamps) + windowMs).toISOString();

    let nearby = [];
    try {
        nearby = await supabaseAdminFetch(
            `spotitracker_listens?user_id=eq.${encodeURIComponent(userId)}&played_at=gte.${encodeURIComponent(minIso)}&played_at=lte.${encodeURIComponent(maxIso)}&select=id,played_at,track_name,artist_name,duration_ms&order=id.asc&limit=500`
        ) || [];
    } catch (e) {
        console.warn('No se pudo verificar duplicados concurrentes:', e.message);
        return insertedRows;
    }

    const insertedIdSet = new Set(insertedWithIds.map(r => r.id));
    const survivors = [];
    const toDeleteIds = [];

    for (const cand of nearby) {
        const key = normalizeListenKey(cand.track_name, cand.artist_name);
        const ms = new Date(cand.played_at).getTime();
        const dur = Number(cand.duration_ms || 0);
        if (!Number.isFinite(ms)) continue;

        const match = survivors.find(s =>
            s.key === key && Math.abs(s.ms - ms) <= computeEffectivePairWindowMs(dur, s.durationMs, windowMs)
        );
        if (match) {
            if (insertedIdSet.has(cand.id)) {
                toDeleteIds.push(cand.id);
            }
        } else {
            survivors.push({ id: cand.id, key, ms, durationMs: dur });
        }
    }

    if (toDeleteIds.length > 0) {
        try {
            await supabaseAdminFetch(
                `spotitracker_listens?id=in.(${toDeleteIds.map(id => encodeURIComponent(id)).join(',')})`,
                { method: 'DELETE', headers: { Prefer: 'return=minimal' } }
            );
        } catch (e) {
            console.warn('Error limpiando duplicados concurrentes en Supabase:', e.message);
        }
    }

    const deletedSet = new Set(toDeleteIds);
    return insertedRows.filter(r => !deletedSet.has(r?.id));
}

async function insertListensWithDedup(rows, userId = OWNER_USER_ID, windowMs = 60000) {
    const filteredRows = await filterNonDuplicateListens(rows, userId, windowMs);
    if (filteredRows.length === 0) {
        return { filteredCount: 0, insertedRows: [] };
    }

    const inserted = await supabaseAdminFetch('spotitracker_listens?on_conflict=user_id,played_at', {
        method: 'POST',
        headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
        body: JSON.stringify(filteredRows)
    });

    const insertedList = Array.isArray(inserted) ? inserted : [];
    const survivingRows = await cleanupConcurrentDuplicateListens(insertedList, userId, windowMs);
    return { filteredCount: filteredRows.length, insertedRows: survivingRows };
}

// Sincronizar las últimas 50 reproducciones de Spotify hacia Supabase
async function syncSpotifyRecentlyPlayed(userId = OWNER_USER_ID) {
    const spRes = await spotifyOwnerFetch('https://api.spotify.com/v1/me/player/recently-played?limit=50', userId);

    if (!spRes.ok) {
        const errText = await spRes.text();
        throw new Error(`Spotify recently-played error (${spRes.status}): ${errText}`);
    }

    const spData = await spRes.json();
    const items = Array.isArray(spData.items) ? spData.items : [];
    if (items.length === 0) {
        return { ok: true, fetched: 0, inserted: 0, synced_at: new Date().toISOString() };
    }

    const rows = items.map(item => {
        const track = item.track || {};
        const artists = Array.isArray(track.artists) ? track.artists.map(a => a.name).join(', ') : '';
        const images = track.album?.images || [];
        return {
            user_id: userId,
            played_at: item.played_at,
            track_name: track.name || 'Desconocido',
            artist_name: artists || 'Desconocido',
            album_name: track.album?.name || null,
            duration_ms: track.duration_ms || 0,
            spotify_track_id: track.id || null,
            image_url: images[0]?.url || null
        };
    });

    const { insertedRows } = await insertListensWithDedup(rows, userId, 60000);
    return { ok: true, fetched: rows.length, inserted: insertedRows.length, synced_at: new Date().toISOString() };
}

app.all('/api/spotify-sync', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    try {
        const result = await syncSpotifyRecentlyPlayed(OWNER_USER_ID);
        return res.json(result);
    } catch (err) {
        console.error('Error en /api/spotify-sync:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// Registrar stream en vivo cuando una canción termina o se skipea tras >=30s
async function handleSpotifyStreamRecord(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    try {
        const {
            track_name,
            artist_name,
            album_name = null,
            duration_ms = 0,
            spotify_track_id = null,
            image_url = null,
            played_at = null,
            track_start_ms = null
        } = req.body || {};

        const cleanTrackName = String(track_name || '').trim();
        const cleanArtistName = String(artist_name || '').trim();
        if (!cleanTrackName || !cleanArtistName) {
            return res.status(400).json({ ok: false, error: 'Falta track_name o artist_name' });
        }

        const serverNowMs = Date.now();
        const parsedMs = played_at ? new Date(played_at).getTime() : serverNowMs;
        const clampedMs = Number.isFinite(parsedMs) ? Math.min(parsedMs, serverNowMs + 2000) : serverNowMs;
        let canonicalPlayedAt = new Date(clampedMs).toISOString();

        // Verificar primero si Spotify ya publicó este tema en recently-played para usar su timestamp canónico
        const targetKey = normalizeListenKey(cleanTrackName, cleanArtistName);
        const safeDurationMs = Math.max(0, Math.round(Number(duration_ms) || 0));
        const startMs = Number(track_start_ms);
        const minMatchMs = Number.isFinite(startMs)
            ? startMs + 20000
            : clampedMs - Math.max(90000, safeDurationMs);
        const maxMatchMs = serverNowMs + 15000;

        try {
            const rpRes = await spotifyOwnerFetch('https://api.spotify.com/v1/me/player/recently-played?limit=10', OWNER_USER_ID);
            if (rpRes.ok) {
                const rpData = await rpRes.json();
                const items = Array.isArray(rpData?.items) ? rpData.items : [];
                let bestMatch = null;
                let bestMatchMs = -1;
                for (const item of items) {
                    const t = item?.track;
                    if (!t || !item?.played_at) continue;
                    const itemArtists = Array.isArray(t.artists) ? t.artists.map(a => a.name).join(', ') : '';
                    if (normalizeListenKey(t.name, itemArtists) !== targetKey) continue;
                    const itemMs = new Date(item.played_at).getTime();
                    if (!Number.isFinite(itemMs) || itemMs < minMatchMs || itemMs > maxMatchMs) continue;
                    if (itemMs > bestMatchMs) {
                        bestMatchMs = itemMs;
                        bestMatch = item;
                    }
                }
                if (bestMatch) {
                    canonicalPlayedAt = bestMatch.played_at;
                }
            }
        } catch (e) {
            // Si falla la consulta rápida a recently-played, seguimos con el timestamp estimado
        }

        const row = {
            user_id: OWNER_USER_ID,
            played_at: canonicalPlayedAt,
            track_name: cleanTrackName,
            artist_name: cleanArtistName,
            album_name: album_name ? String(album_name).trim() : null,
            duration_ms: safeDurationMs,
            spotify_track_id: spotify_track_id ? String(spotify_track_id).trim() : null,
            image_url: image_url ? String(image_url).trim() : null
        };

        const { insertedRows } = await insertListensWithDedup([row], OWNER_USER_ID, 60000);
        return res.json({
            ok: true,
            inserted: insertedRows.length > 0,
            row: insertedRows[0] || row
        });
    } catch (err) {
        console.error('Error en /api/spotify-stream:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
}

app.post('/api/spotify-stream', handleSpotifyStreamRecord);
app.post('/api/spotify-scrobble', handleSpotifyStreamRecord);

// Sonando ahora en vivo desde Spotify (para Dynamic Island)
app.get('/api/spotify-now-playing', async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    try {
        const [cpRes, rpRes] = await Promise.all([
            spotifyOwnerFetch('https://api.spotify.com/v1/me/player/currently-playing', OWNER_USER_ID),
            spotifyOwnerFetch('https://api.spotify.com/v1/me/player/recently-played?limit=5', OWNER_USER_ID)
        ]);

        if (cpRes.status === 401 || rpRes.status === 401) {
            throw new Error('Token de Spotify inválido o revocado tras reintento (401).');
        }

        let recentItems = [];
        let last = null;
        if (rpRes.ok) {
            const rpData = await rpRes.json();
            const items = Array.isArray(rpData?.items) ? rpData.items : [];
            last = items[0] || null;
            recentItems = items
                .filter(it => it?.track && it?.played_at)
                .map(it => ({
                    track_name: it.track.name || '',
                    artist_name: Array.isArray(it.track.artists) ? it.track.artists.map(a => a.name).join(', ') : '',
                    duration_ms: it.track.duration_ms || 0,
                    spotify_track_id: it.track.id || null,
                    played_at: it.played_at
                }));
        }
        const lastPlayedAt = last?.played_at || null;
        const serverNowMs = Date.now();

        if (cpRes.status === 200) {
            const cpData = await cpRes.json();
            if (cpData && cpData.item) {
                const track = cpData.item;
                const artists = Array.isArray(track.artists) ? track.artists.map(a => a.name).join(', ') : '';
                const isPlaying = Boolean(cpData.is_playing);
                return res.json({
                    isPlaying,
                    isPaused: !isPlaying,
                    source: 'currently-playing',
                    track_name: track.name,
                    artist_name: artists,
                    album_name: track.album?.name || '',
                    image_url: track.album?.images?.[0]?.url || null,
                    duration_ms: track.duration_ms || 0,
                    progress_ms: cpData.progress_ms || 0,
                    spotify_track_id: track.id || null,
                    played_at: null,
                    last_played_at: lastPlayedAt,
                    recent_items: recentItems,
                    server_now_ms: serverNowMs
                });
            }
        }

        // Fallback: última canción reproducida
        if (last && last.track) {
            const track = last.track;
            const artists = Array.isArray(track.artists) ? track.artists.map(a => a.name).join(', ') : '';
            return res.json({
                isPlaying: false,
                isPaused: false,
                source: 'recently-played',
                track_name: track.name,
                artist_name: artists,
                album_name: track.album?.name || '',
                image_url: track.album?.images?.[0]?.url || null,
                duration_ms: track.duration_ms || 0,
                progress_ms: 0,
                spotify_track_id: track.id || null,
                played_at: last.played_at,
                last_played_at: lastPlayedAt,
                recent_items: recentItems,
                server_now_ms: serverNowMs
            });
        }

        return res.json({
            isPlaying: false,
            isPaused: false,
            source: 'none',
            last_played_at: lastPlayedAt,
            recent_items: recentItems,
            server_now_ms: serverNowMs
        });
    } catch (err) {
        console.error('Error en /api/spotify-now-playing:', err.message);
        return res.status(500).json({ isPlaying: false, error: err.message });
    }
});

app.get('/api/auth/owner-session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = readOwnerSession(req);
    return res.json({
        authenticated: Boolean(session),
        user: session ? session.username : null,
        isOwner: Boolean(session?.isOwner)
    });
});

app.post('/api/auth/owner-session', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const username = String(req.body?.username || '').trim();
        const password = String(req.body?.password || '');
        const uKey = username.toLowerCase();
        if (!uKey || !password) {
            return res.status(400).json({ ok: false, error: 'Usuario o contraseña requeridos.' });
        }
        if (uKey !== 'vrak' && uKey !== LASTFM_OWNER_USER) {
            return res.status(403).json({ ok: false, error: 'Solo la cuenta administradora puede iniciar sesión privilegiada.' });
        }

        const rows = await supabaseAdminFetch(`spotitracker_profile?id=eq.${encodeURIComponent(`auth_user_${uKey}`)}&select=state&limit=1`);
        const account = Array.isArray(rows) ? rows[0]?.state : null;
        if (!account || !account.salt || !account.passwordHash) {
            return res.status(401).json({ ok: false, error: 'Cuenta administradora no encontrada.' });
        }
        if (!verifyPasswordHashPBKDF2(password, account.salt, account.passwordHash)) {
            return res.status(401).json({ ok: false, error: 'Contraseña incorrecta.' });
        }

        const token = signOwnerSession(account.username || OWNER_USER_ID);
        if (token) {
            res.setHeader('Set-Cookie', makeCookie(req, OWNER_COOKIE_NAME, token, LASTFM_SESSION_MAX_AGE, '/api'));
        }
        return res.json({ ok: true, user: account.username || OWNER_USER_ID, isOwner: true });
    } catch (err) {
        console.error('Error en /api/auth/owner-session:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

app.delete('/api/auth/owner-session', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Set-Cookie', makeCookie(req, OWNER_COOKIE_NAME, '', 0, '/api'));
    return res.status(204).end();
});

async function handleImportStreams(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const session = readOwnerSession(req);
    if (!session || !session.isOwner) {
        return res.status(401).json({ ok: false, error: 'Sesión de administrador requerida para importar historial.' });
    }

    try {
        const rawList = Array.isArray(req.body?.streams)
            ? req.body.streams
            : (Array.isArray(req.body?.listens) ? req.body.listens : []);
        if (rawList.length === 0) {
            return res.status(400).json({ ok: false, error: 'No se recibieron streams válidos.' });
        }
        if (rawList.length > 500) {
            return res.status(400).json({ ok: false, error: 'Máximo 500 streams por lote.' });
        }

        const seenPlayedAt = new Set();
        const sanitized = [];
        for (const item of rawList) {
            const trackName = String(item?.track_name || '').trim();
            const artistName = String(item?.artist_name || '').trim();
            const playedMs = Date.parse(item?.played_at || '');
            if (!trackName || !artistName || !Number.isFinite(playedMs) || playedMs <= 0) continue;

            let uniqueMs = playedMs;
            while (seenPlayedAt.has(uniqueMs)) uniqueMs += 1;
            seenPlayedAt.add(uniqueMs);

            sanitized.push({
                user_id: OWNER_USER_ID,
                played_at: new Date(uniqueMs).toISOString(),
                track_name: trackName,
                artist_name: artistName,
                album_name: item?.album_name ? String(item.album_name).trim() : null,
                duration_ms: Math.max(0, Math.round(Number(item?.duration_ms) || 0)),
                spotify_track_id: item?.spotify_track_id ? String(item.spotify_track_id).trim() : null,
                image_url: item?.image_url ? String(item.image_url).trim() : null
            });
        }

        if (sanitized.length === 0) {
            return res.status(400).json({ ok: false, error: 'Ninguna fila tenía track_name, artist_name y played_at válidos.' });
        }

        const { filteredCount, insertedRows } = await insertListensWithDedup(sanitized, OWNER_USER_ID, 60000);
        return res.json({
            ok: true,
            received: sanitized.length,
            filtered: filteredCount,
            inserted: insertedRows.length
        });
    } catch (err) {
        console.error('Error en /api/streams/import:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
}

app.post('/api/streams/import', handleImportStreams);
app.post('/api/import-listens', handleImportStreams);

// ============================================================================
// CURADOR DE PLAYLISTS SEMESTRALES (Borradores por ciclo + Molva)
// ============================================================================

async function supabaseCuratorFetch(path, options = {}) {
    const apiKey = SUPABASE_SERVICE_KEY || SUPABASE_ANON_FALLBACK;
    const headers = {
        apikey: apiKey,
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...(options.headers || {})
    };
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        ...options,
        headers
    });
    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Supabase curator error (${res.status}): ${errText}`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
}

function extractDraftsMapFromProfileState(state) {
    const drafts = {};
    if (state?.curatorDrafts && typeof state.curatorDrafts === 'object') {
        Object.values(state.curatorDrafts).forEach(d => {
            if (d && typeof d === 'object' && d.cycleKey) {
                drafts[d.cycleKey] = d;
            }
        });
    }
    if (state?.curatorDraft && typeof state.curatorDraft === 'object' && state.curatorDraft.cycleKey) {
        const d = state.curatorDraft;
        const prev = drafts[d.cycleKey];
        if (!prev || (Date.parse(d.updatedAt || '') || 0) >= (Date.parse(prev.updatedAt || '') || 0)) {
            drafts[d.cycleKey] = d;
        }
    }
    return drafts;
}

app.get('/api/curator/state', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const [curatorRows, profileRows] = await Promise.all([
            supabaseCuratorFetch('spotitracker_curator?select=id,cycle_year,cycle_half,target_count,selected_tracks,settings,updated_at'),
            supabaseCuratorFetch('spotitracker_profile?id=eq.default&select=state&limit=1')
        ]);
        const profileState = Array.isArray(profileRows) ? (profileRows[0]?.state || {}) : {};
        const drafts = extractDraftsMapFromProfileState(profileState);
        return res.json({
            ok: true,
            playlists: Array.isArray(curatorRows) ? curatorRows : [],
            drafts
        });
    } catch (err) {
        console.error('Error en GET /api/curator/state:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/curator/drafts', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const draft = req.body?.draft;
        const cycleKey = String(req.body?.cycleKey || draft?.cycleKey || '').trim();
        if (!cycleKey || !draft || typeof draft !== 'object') {
            return res.status(400).json({ ok: false, error: 'cycleKey y draft son requeridos.' });
        }

        const profileRows = await supabaseCuratorFetch('spotitracker_profile?id=eq.default&select=state&limit=1');
        const currentState = (Array.isArray(profileRows) && profileRows[0]?.state && typeof profileRows[0].state === 'object')
            ? { ...profileRows[0].state }
            : {};

        const drafts = extractDraftsMapFromProfileState(currentState);
        drafts[cycleKey] = { ...draft, cycleKey, updatedAt: draft.updatedAt || new Date().toISOString() };
        currentState.curatorDrafts = drafts;
        delete currentState.curatorDraft;

        await supabaseCuratorFetch('spotitracker_profile', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify({
                id: 'default',
                user_id: OWNER_USER_ID,
                state: currentState,
                updated_at: new Date().toISOString()
            })
        });

        return res.json({ ok: true, cycleKey, draft: drafts[cycleKey], drafts });
    } catch (err) {
        console.error('Error en POST /api/curator/drafts:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

app.delete('/api/curator/drafts/:cycleKey', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const cycleKey = String(req.params.cycleKey || '').trim();
        if (!cycleKey) {
            return res.status(400).json({ ok: false, error: 'cycleKey requerido.' });
        }

        const profileRows = await supabaseCuratorFetch('spotitracker_profile?id=eq.default&select=state&limit=1');
        const currentState = (Array.isArray(profileRows) && profileRows[0]?.state && typeof profileRows[0].state === 'object')
            ? { ...profileRows[0].state }
            : {};

        const drafts = extractDraftsMapFromProfileState(currentState);
        delete drafts[cycleKey];
        currentState.curatorDrafts = drafts;
        if (currentState.curatorDraft?.cycleKey === cycleKey) {
            delete currentState.curatorDraft;
        }

        await supabaseCuratorFetch('spotitracker_profile', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify({
                id: 'default',
                user_id: OWNER_USER_ID,
                state: currentState,
                updated_at: new Date().toISOString()
            })
        });

        return res.json({ ok: true, cycleKey, drafts });
    } catch (err) {
        console.error('Error en DELETE /api/curator/drafts:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

app.post('/api/curator/molva', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
        const cycleYear = String(req.body?.cycle_year || '').trim();
        const cycleHalf = String(req.body?.cycle_half || '').trim();
        const selectedTracks = Array.isArray(req.body?.selected_tracks) ? req.body.selected_tracks : [];
        if (!cycleYear || !cycleHalf || selectedTracks.length === 0) {
            return res.status(400).json({ ok: false, error: 'cycle_year, cycle_half y selected_tracks son requeridos.' });
        }

        const rowId = `cycle-${cycleYear}-${cycleHalf}`;
        let existingMolvaSettings = null;
        try {
            const existingRows = await supabaseCuratorFetch(`spotitracker_curator?id=eq.${encodeURIComponent(rowId)}&select=settings&limit=1`);
            if (Array.isArray(existingRows) && existingRows[0]?.settings?.molva) {
                existingMolvaSettings = existingRows[0].settings.molva;
            }
        } catch {}

        const incomingSettings = (req.body?.settings && typeof req.body.settings === 'object') ? req.body.settings : {};
        const mergedSettings = {
            ...incomingSettings,
            ...(existingMolvaSettings && !incomingSettings.molva ? { molva: existingMolvaSettings } : {})
        };

        const payload = {
            id: rowId,
            user_id: OWNER_USER_ID,
            cycle_year: cycleYear,
            cycle_half: cycleHalf,
            target_count: parseInt(req.body?.target_count || '25', 10) || 25,
            selected_tracks: selectedTracks,
            honorable_mentions: Array.isArray(req.body?.honorable_mentions) ? req.body.honorable_mentions : [],
            year_favorites: Array.isArray(req.body?.year_favorites) ? req.body.year_favorites : [],
            settings: mergedSettings,
            updated_at: new Date().toISOString()
        };

        await supabaseCuratorFetch('spotitracker_curator', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates' },
            body: JSON.stringify(payload)
        });

        return res.json({ ok: true, id: rowId, playlist: payload });
    } catch (err) {
        console.error('Error en POST /api/curator/molva:', err.message);
        return res.status(500).json({ ok: false, error: err.message });
    }
});

// ============================================================================
// API v1 PARA MOLVA (Servicio oficial de cálculo de streams)
// ============================================================================

function getConfiguredMolvaApiKey() {
    return String(process.env.MOLVA_API_KEY || process.env.TUNE_TRACKER_API_KEY || '').trim();
}

function verifyMolvaApiKey(req) {
    const expectedKey = getConfiguredMolvaApiKey();
    if (!expectedKey) return true;

    const headerKey = typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'].trim() : '';
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const bearerKey = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : '';
    const provided = headerKey || bearerKey;
    if (!provided) return false;

    const expectedBuf = Buffer.from(expectedKey);
    const providedBuf = Buffer.from(provided);
    if (expectedBuf.length !== providedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

app.post('/api/v1/molva/streams', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!verifyMolvaApiKey(req)) {
        return res.status(401).json({
            ok: false,
            success: false,
            error: 'API key inválida o faltante para acceder a Tune-Tracker API.'
        });
    }

    try {
        const body = req.body || {};
        if (!Array.isArray(body.tracks)) {
            return res.status(400).json({
                ok: false,
                success: false,
                error: 'El campo "tracks" debe ser un arreglo.'
            });
        }
        if (body.tracks.length > 500) {
            return res.status(400).json({
                ok: false,
                success: false,
                error: 'Máximo 500 canciones por solicitud.'
            });
        }

        const allowYearFallback = body.allowYearFallback !== false;
        const fallbackRange = getDefaultRangeForPlaylist({
            releaseType: body.release_type,
            releaseDate: body.release_date,
            cycleYear: body.cycle_year,
            cycleHalf: body.cycle_half,
            title: body.title
        });

        const rangeStart = String(body.range_start || fallbackRange?.range_start || '').trim();
        const rangeEnd = String(body.range_end || fallbackRange?.range_end || '').trim();

        if (!rangeStart || !rangeEnd) {
            return res.status(400).json({
                ok: false,
                success: false,
                error: 'Debes indicar fecha de inicio y fin para calcular los streams.'
            });
        }
        if (!isValidYmd(rangeStart) || !isValidYmd(rangeEnd) || rangeStart > rangeEnd) {
            return res.status(400).json({
                ok: false,
                success: false,
                error: 'Formato de rango inválido. Usa YYYY-MM-DD con range_start <= range_end.'
            });
        }

        if (body.tracks.length === 0) {
            return res.json({
                ok: true,
                success: true,
                range_start: rangeStart,
                range_end: rangeEnd,
                results: [],
                meta: {
                    listens_start: LISTENS_START_YMD,
                    history_end: UNIFIED_HISTORY_END_YMD,
                    listens_rows_checked: 0,
                    history_loaded: false,
                    history_source: null,
                    served_by: 'tune-tracker-api'
                }
            });
        }

        const baseUrl = resolveAppBaseUrl(req);
        const [historyBundle, tidalBundle, streamsInRange, profileRows] = await Promise.all([
            loadUnifiedHistory(baseUrl),
            loadTidalEstimates(baseUrl),
            fetchStreamsInRange(supabaseCuratorFetch, rangeStart, rangeEnd, OWNER_USER_ID),
            supabaseCuratorFetch('spotitracker_profile?id=eq.default&select=state&limit=1')
        ]);

        const unifiedHistory = historyBundle?.data || null;
        const tidalEstimates = tidalBundle?.data || null;
        const streamOverridesTracks = Array.isArray(profileRows)
            ? (profileRows[0]?.state?.streamOverrides?.tracks || {})
            : {};

        const results = computeStreamsForTracks({
            tracks: body.tracks,
            rangeStart,
            rangeEnd,
            unifiedHistory,
            streamsInRange,
            streamOverridesTracks,
            tidalEstimates,
            allowYearFallback
        });

        return res.json({
            ok: true,
            success: true,
            range_start: rangeStart,
            range_end: rangeEnd,
            results,
            meta: {
                streams_start: LISTENS_START_YMD,
                listens_start: LISTENS_START_YMD,
                history_end: UNIFIED_HISTORY_END_YMD,
                history_last_stream: unifiedHistory?.summary?.lastStream || null,
                history_loaded: Boolean(unifiedHistory),
                history_source: historyBundle?.source || null,
                tidal_loaded: Boolean(tidalEstimates),
                tidal_source: tidalBundle?.source || null,
                streams_rows_checked: streamsInRange.length,
                listens_rows_checked: streamsInRange.length,
                served_by: 'tune-tracker-api'
            }
        });
    } catch (err) {
        console.error('Error en POST /api/v1/molva/streams:', err.message);
        return res.status(500).json({
            ok: false,
            success: false,
            error: err.message || 'Error calculando streams desde Tune-Tracker.'
        });
    }
});

const streamHelpers = {
    normalizeStreamKey: normalizeListenKey,
    normalizeListenKey,
    computeEffectivePairWindowMs,
    filterNonDuplicateStreams: filterNonDuplicateListens,
    filterNonDuplicateListens,
    cleanupConcurrentDuplicateStreams: cleanupConcurrentDuplicateListens,
    cleanupConcurrentDuplicateListens,
    insertStreamsWithDedup: insertListensWithDedup,
    insertListensWithDedup,
    syncSpotifyRecentlyPlayed,
    verifyPasswordHashPBKDF2
};

app.locals.streamHelpers = streamHelpers;
app.locals.scrobbleHelpers = streamHelpers;

module.exports = app;
