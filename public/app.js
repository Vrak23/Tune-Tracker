
// ----------------------------------------------------
// FIREBASE CLOUD CONFIGURATION & INIT (Seguro sin keys en crudo)
// ----------------------------------------------------
let firebaseApp = null;
let firestoreDb = null;
let isFirestoreBlocked = false;

async function initFirebase() {
    if (typeof firebase === 'undefined' || firebaseApp) return;
    try {
        let cfg = null;
        try {
            const res = await fetch('/api/firebase-config');
            if (res.ok) cfg = await res.json();
        } catch (_) {}
        if (!cfg) {
            cfg = {
                authDomain: 'spotitracker-87628.firebaseapp.com',
                projectId: 'spotitracker-87628',
                storageBucket: 'spotitracker-87628.firebasestorage.app',
                messagingSenderId: '238554343121',
                appId: '1:238554343121:web:9e79d1dbb285826ce287f0',
                measurementId: 'G-FGECCQ5YVV'
            };
        }
        firebaseApp = firebase.initializeApp(cfg);
        if (firebase.firestore) firestoreDb = firebase.firestore();
        console.log('Firebase inicializado correctamente');
    } catch (e) {
        console.warn('Firebase init:', e);
    }
}
initFirebase();

// ----------------------------------------------------
// ----------------------------------------------------
// TUNE TRACKER: ROLES, DEMO MODE & OWNER MODE SYSTEM
// ----------------------------------------------------
const DEFAULT_LASTFM_USER = 'Vrak_23';
const DEFAULT_LASTFM_KEY = '82a251af624ca33e3d59215313af74c2';

// Supabase Configuration (Central-de-estudio)
const SUPABASE_PROJECT_URL = 'https://znbihwazambtwjwizmsn.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_C7JjbD4TMFzBGysYO835GQ_s1rRzvm-';
const SUPABASE_REST_URL = `${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_curator`;
const CLOUD_AUTOSYNC_KEY = 'spotitracker_cloud_autosync';
const CLOUD_LAST_SYNC_KEY = 'spotitracker_cloud_last_sync';
const SUPABASE_LISTENS_URL = `${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_listens`;
const SPOTIFY_OWNER_USER_ID = 'Vrak_23';
let _lastSpotifySyncAt = 0;

async function syncSpotifyRefreshTokenToBackend(refreshToken, accessTokenVal, expiresIn) {
    if (!refreshToken) return false;
    try {
        const res = await fetch('/api/spotify-token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                user_id: SPOTIFY_OWNER_USER_ID,
                refresh_token: refreshToken,
                access_token: accessTokenVal || null,
                expires_in: expiresIn || 3600
            })
        });
        return res.ok;
    } catch (e) {
        console.warn('No se pudo respaldar refresh_token en backend:', e);
        return false;
    }
}

let _spotifySyncInFlight = null;

async function triggerSpotifySync(force = false) {
    const now = Date.now();
    if (!force && now - _lastSpotifySyncAt < 90000) return;
    if (_spotifySyncInFlight) return _spotifySyncInFlight;

    _spotifySyncInFlight = (async () => {
        try {
            const res = await fetch('/api/spotify-sync', { method: 'POST', cache: 'no-store' });
            if (res.ok) {
                _lastSpotifySyncAt = Date.now();
            }
        } catch (e) {
            console.warn('Error en sync de Spotify:', e);
        } finally {
            _spotifySyncInFlight = null;
        }
    })();

    return _spotifySyncInFlight;
}

async function fetchSupabaseListens({ fromIso = null, toIso = null, limit = 1000, offset = 0, userId = SPOTIFY_OWNER_USER_ID } = {}) {
    const params = new URLSearchParams({
        select: 'played_at,track_name,artist_name,album_name,duration_ms,spotify_track_id,image_url',
        user_id: `eq.${userId}`,
        order: 'played_at.desc',
        limit: String(limit),
        offset: String(offset)
    });
    let url = `${SUPABASE_LISTENS_URL}?${params.toString()}`;
    if (fromIso) url += `&played_at=gte.${encodeURIComponent(fromIso)}`;
    if (toIso) url += `&played_at=lte.${encodeURIComponent(toIso)}`;

    const res = await fetch(url, {
        cache: 'no-store',
        headers: {
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`
        }
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
}

async function fetchSupabaseListensSince(fromIso, maxPages = 5) {
    const all = [];
    const pageSize = 1000;
    for (let page = 0; page < maxPages; page++) {
        const batch = await fetchSupabaseListens({
            fromIso,
            limit: pageSize,
            offset: page * pageSize
        });
        if (batch.length === 0) break;
        all.push(...batch);
        if (batch.length < pageSize) break;
    }
    return all;
}

function listensToLastFmTracks(listens) {
    return listens.map(row => ({
        name: row.track_name,
        artist: { '#text': row.artist_name, name: row.artist_name },
        album: { '#text': row.album_name || '' },
        date: { uts: String(Math.floor(new Date(row.played_at).getTime() / 1000)), '#text': row.played_at },
        image: row.image_url ? [{ '#text': row.image_url, size: 'extralarge' }] : [],
        duration_ms: row.duration_ms || 0,
        spotify_track_id: row.spotify_track_id || null
    }));
}

function computeTopsFromListens(listens, type = 'tracks', limit = 50) {
    const normalizedTracks = dedupeScrobbleList(listensToLastFmTracks(Array.isArray(listens) ? listens : []), 60);
    const map = new Map();
    for (const row of normalizedTracks) {
        const artistName = row.artist?.name || row.artist?.['#text'] || '';
        const albumName = row.album?.['#text'] || row.album?.name || '';
        const trackName = row.name || '';
        const imageUrl = row.image?.[0]?.['#text'] || null;

        let key = '';
        let name = '';
        let artist = artistName;
        if (type === 'artists') {
            name = artistName || 'Desconocido';
            key = name.toLowerCase();
            artist = '';
        } else if (type === 'albums') {
            name = albumName || trackName || 'Desconocido';
            key = `${name.toLowerCase()}|||${artist.toLowerCase()}`;
        } else {
            name = trackName || 'Desconocido';
            key = `${name.toLowerCase()}|||${artist.toLowerCase()}`;
        }
        const existing = map.get(key);
        if (existing) {
            existing.playcount += 1;
            if (!existing.image_url && imageUrl) existing.image_url = imageUrl;
        } else {
            map.set(key, {
                name,
                artist,
                playcount: 1,
                image_url: imageUrl
            });
        }
    }
    return Array.from(map.values())
        .sort((a, b) => b.playcount - a.playcount)
        .slice(0, limit);
}

// Global Legacy Filter Elements (Safe declarations to prevent TDZ/ReferenceError)
let yearsFilterContainer = null;
let yearsPillList = null;
let monthsFilterContainer = null;
let monthsPillList = null;

let isDemoSession = false;
let isVerifiedLastFmOwner = false;

function isDemoMode() {
    return isDemoSession || sessionStorage.getItem('tunetracker_demo_session') === 'true';
}
window.isDemoMode = isDemoMode;

function isAppOwner() {
    if (isDemoMode()) return false;
    return isVerifiedLastFmOwner;
}
window.isAppOwner = isAppOwner;

function buildDemoDatabase() {
    const demoTracks = [
        { name: 'Starboy', artist: 'The Weeknd', album: 'Starboy', plays: 312, count: 312, hours: 19.9, ms: 312 * 230000, first: '2022-03-14', last: '2026-10-29', byYear: { '2022': 45, '2023': 78, '2024': 64, '2025': 70, '2026': 55 } },
        { name: 'Instant Crush (feat. Julian Casablancas)', artist: 'Daft Punk', album: 'Random Access Memories', plays: 284, count: 284, hours: 26.5, ms: 284 * 337000, first: '2021-06-10', last: '2026-10-28', byYear: { '2021': 40, '2022': 52, '2023': 60, '2024': 48, '2025': 44, '2026': 40 } },
        { name: 'Do I Wanna Know?', artist: 'Arctic Monkeys', album: 'AM', plays: 265, count: 265, hours: 20.0, ms: 265 * 272000, first: '2021-02-19', last: '2026-10-30', byYear: { '2021': 50, '2022': 45, '2023': 42, '2024': 48, '2025': 45, '2026': 35 } },
        { name: 'Levitating', artist: 'Dua Lipa', album: 'Future Nostalgia', plays: 248, count: 248, hours: 14.0, ms: 248 * 203000, first: '2021-05-01', last: '2026-10-25', byYear: { '2021': 65, '2022': 55, '2023': 40, '2024': 35, '2025': 30, '2026': 23 } },
        { name: 'The Less I Know The Better', artist: 'Tame Impala', album: 'Currents', plays: 231, count: 231, hours: 13.8, ms: 231 * 216000, first: '2021-08-12', last: '2026-10-27', byYear: { '2021': 35, '2022': 48, '2023': 44, '2024': 40, '2025': 36, '2026': 28 } },
        { name: 'Feel Good Inc.', artist: 'Gorillaz', album: 'Demon Days', plays: 219, count: 219, hours: 13.5, ms: 219 * 222000, first: '2021-04-20', last: '2026-10-24', byYear: { '2021': 30, '2022': 42, '2023': 45, '2024': 38, '2025': 34, '2026': 30 } },
        { name: 'Blinding Lights', artist: 'The Weeknd', album: 'After Hours', plays: 210, count: 210, hours: 11.6, ms: 210 * 200000, first: '2021-01-11', last: '2026-10-26', byYear: { '2021': 55, '2022': 40, '2023': 35, '2024': 30, '2025': 28, '2026': 22 } },
        { name: 'Midnight City', artist: 'M83', album: "Hurry Up, We're Dreaming", plays: 196, count: 196, hours: 13.2, ms: 196 * 243000, first: '2022-01-08', last: '2026-10-22', byYear: { '2022': 44, '2023': 38, '2024': 42, '2025': 40, '2026': 32 } },
        { name: 'Sweater Weather', artist: 'The Neighbourhood', album: 'I Love You.', plays: 185, count: 185, hours: 12.3, ms: 185 * 240000, first: '2021-11-05', last: '2026-10-20', byYear: { '2021': 22, '2022': 38, '2023': 40, '2024': 35, '2025': 28, '2026': 22 } },
        { name: 'Get Lucky (feat. Pharrell Williams)', artist: 'Daft Punk', album: 'Random Access Memories', plays: 174, count: 174, hours: 12.0, ms: 174 * 248000, first: '2021-07-15', last: '2026-10-19', byYear: { '2021': 30, '2022': 34, '2023': 32, '2024': 28, '2025': 26, '2026': 24 } },
        { name: '505', artist: 'Arctic Monkeys', album: 'Favourite Worst Nightmare', plays: 168, count: 168, hours: 11.8, ms: 168 * 253000, first: '2022-04-02', last: '2026-10-21', byYear: { '2022': 36, '2023': 38, '2024': 34, '2025': 32, '2026': 28 } },
        { name: 'BIRDS OF A FEATHER', artist: 'Billie Eilish', album: 'HIT ME HARD AND SOFT', plays: 159, count: 159, hours: 9.3, ms: 159 * 210000, first: '2024-05-18', last: '2026-10-30', byYear: { '2024': 62, '2025': 54, '2026': 43 } },
        { name: 'Vivir Mi Vida', artist: 'Marc Anthony', album: '3.0', plays: 145, count: 145, hours: 10.1, ms: 145 * 252000, first: '2021-09-12', last: '2026-10-15', byYear: { '2021': 25, '2022': 28, '2023': 26, '2024': 24, '2025': 22, '2026': 20 } },
        { name: 'Clocks', artist: 'Coldplay', album: 'A Rush of Blood to the Head', plays: 138, count: 138, hours: 11.7, ms: 138 * 307000, first: '2021-03-22', last: '2026-10-18', byYear: { '2021': 24, '2022': 26, '2023': 25, '2024': 23, '2025': 22, '2026': 18 } },
        { name: 'On Melancholy Hill', artist: 'Gorillaz', album: 'Plastic Beach', plays: 132, count: 132, hours: 8.5, ms: 132 * 233000, first: '2022-02-14', last: '2026-10-17', byYear: { '2022': 28, '2023': 28, '2024': 26, '2025': 26, '2026': 24 } }
    ];

    const demoArtists = [
        { name: 'The Weeknd', plays: 845, count: 845, hours: 50.5, ms: 845 * 215000, first: '2021-01-11', last: '2026-10-29', byYear: { '2021': 120, '2022': 155, '2023': 160, '2024': 145, '2025': 140, '2026': 125 } },
        { name: 'Daft Punk', plays: 760, count: 760, hours: 55.9, ms: 760 * 265000, first: '2021-06-10', last: '2026-10-28', byYear: { '2021': 110, '2022': 135, '2023': 140, '2024': 130, '2025': 125, '2026': 120 } },
        { name: 'Arctic Monkeys', plays: 710, count: 710, hours: 48.3, ms: 710 * 245000, first: '2021-02-19', last: '2026-10-30', byYear: { '2021': 105, '2022': 125, '2023': 130, '2024': 120, '2025': 120, '2026': 110 } },
        { name: 'Gorillaz', plays: 620, count: 620, hours: 39.2, ms: 620 * 228000, first: '2021-04-20', last: '2026-10-24', byYear: { '2021': 90, '2022': 110, '2023': 115, '2024': 105, '2025': 105, '2026': 95 } },
        { name: 'Dua Lipa', plays: 580, count: 580, hours: 33.0, ms: 580 * 205000, first: '2021-05-01', last: '2026-10-25', byYear: { '2021': 115, '2022': 110, '2023': 95, '2024': 90, '2025': 90, '2026': 80 } },
        { name: 'Tame Impala', plays: 540, count: 540, hours: 35.2, ms: 540 * 235000, first: '2021-08-12', last: '2026-10-27', byYear: { '2021': 80, '2022': 95, '2023': 100, '2024': 95, '2025': 90, '2026': 80 } },
        { name: 'Coldplay', plays: 490, count: 490, hours: 35.4, ms: 490 * 260000, first: '2021-03-22', last: '2026-10-18', byYear: { '2021': 75, '2022': 85, '2023': 90, '2024': 85, '2025': 80, '2026': 75 } },
        { name: 'Billie Eilish', plays: 465, count: 465, hours: 27.4, ms: 465 * 212000, first: '2021-07-30', last: '2026-10-30', byYear: { '2021': 55, '2022': 65, '2023': 70, '2024': 95, '2025': 95, '2026': 85 } },
        { name: 'M83', plays: 410, count: 410, hours: 27.5, ms: 410 * 242000, first: '2022-01-08', last: '2026-10-22', byYear: { '2022': 85, '2023': 85, '2024': 82, '2025': 80, '2026': 78 } },
        { name: 'The Neighbourhood', plays: 385, count: 385, hours: 25.4, ms: 385 * 238000, first: '2021-11-05', last: '2026-10-20', byYear: { '2021': 45, '2022': 70, '2023': 75, '2024': 70, '2025': 65, '2026': 60 } }
    ];

    const demoAlbums = [
        { name: 'Random Access Memories', artist: 'Daft Punk', plays: 520, count: 520, hours: 38.2, ms: 520 * 265000, first: '2021-06-10', last: '2026-10-28', byYear: { '2021': 80, '2022': 95, '2023': 95, '2024': 85, '2025': 85, '2026': 80 } },
        { name: 'Starboy', artist: 'The Weeknd', plays: 480, count: 480, hours: 30.0, ms: 480 * 225000, first: '2022-03-14', last: '2026-10-29', byYear: { '2022': 90, '2023': 105, '2024': 95, '2025': 100, '2026': 90 } },
        { name: 'AM', artist: 'Arctic Monkeys', plays: 450, count: 450, hours: 30.0, ms: 450 * 240000, first: '2021-02-19', last: '2026-10-30', byYear: { '2021': 75, '2022': 80, '2023': 80, '2024': 75, '2025': 75, '2026': 65 } },
        { name: 'Future Nostalgia', artist: 'Dua Lipa', plays: 410, count: 410, hours: 23.1, ms: 410 * 203000, first: '2021-05-01', last: '2026-10-25', byYear: { '2021': 90, '2022': 85, '2023': 65, '2024': 60, '2025': 58, '2026': 52 } },
        { name: 'Currents', artist: 'Tame Impala', plays: 390, count: 390, hours: 24.9, ms: 390 * 230000, first: '2021-08-12', last: '2026-10-27', byYear: { '2021': 60, '2022': 70, '2023': 70, '2024': 65, '2025': 65, '2026': 60 } },
        { name: 'After Hours', artist: 'The Weeknd', plays: 365, count: 365, hours: 21.3, ms: 365 * 210000, first: '2021-01-11', last: '2026-10-26', byYear: { '2021': 75, '2022': 65, '2023': 60, '2024': 58, '2025': 55, '2026': 52 } },
        { name: 'Demon Days', artist: 'Gorillaz', plays: 340, count: 340, hours: 21.0, ms: 340 * 222000, first: '2021-04-20', last: '2026-10-24', byYear: { '2021': 55, '2022': 60, '2023': 60, '2024': 58, '2025': 55, '2026': 52 } }
    ];

    const tracksLookup = {};
    demoTracks.forEach(t => {
        const key1 = `${t.name.toLowerCase()}|||${t.artist.toLowerCase()}`;
        const key2 = `${t.name.toLowerCase()}:::${t.artist.toLowerCase()}`;
        tracksLookup[key1] = { ...t };
        tracksLookup[key2] = { ...t };
    });

    const artistsLookup = {};
    demoArtists.forEach(a => {
        artistsLookup[a.name.toLowerCase()] = { ...a };
        artistsLookup[normalizeKey(a.name)] = { ...a };
    });

    const albumsLookup = {};
    demoAlbums.forEach(al => {
        const key1 = `${al.name.toLowerCase()}|||${al.artist.toLowerCase()}`;
        const key2 = `${al.name.toLowerCase()}:::${al.artist.toLowerCase()}`;
        albumsLookup[key1] = { ...al };
        albumsLookup[key2] = { ...al };
    });

    const years = ['2021', '2022', '2023', '2024', '2025', '2026'];
    const yearlyTops = {
        overall: {
            plays: 12450,
            hours: 747,
            tracks: demoTracks.map(t => ({ ...t })),
            artists: demoArtists.map(a => ({ ...a })),
            albums: demoAlbums.map(al => ({ ...al }))
        }
    };

    years.forEach(yr => {
        const yTracks = demoTracks
            .filter(t => t.byYear && t.byYear[yr])
            .map(t => ({ ...t, plays: t.byYear[yr], count: t.byYear[yr], ms: t.byYear[yr] * 225000 }))
            .sort((a, b) => b.plays - a.plays);
        const yPlays = yTracks.reduce((acc, x) => acc + x.plays, 0) * 3;
        yearlyTops[yr] = {
            plays: yPlays,
            hours: Math.round(yPlays * 3.6 / 60),
            tracks: yTracks,
            artists: demoArtists
                .filter(a => a.byYear && a.byYear[yr])
                .map(a => ({ ...a, plays: a.byYear[yr], count: a.byYear[yr], ms: a.byYear[yr] * 225000 }))
                .sort((a, b) => b.plays - a.plays),
            albums: demoAlbums
                .filter(al => al.byYear && al.byYear[yr])
                .map(al => ({ ...al, plays: al.byYear[yr], count: al.byYear[yr], ms: al.byYear[yr] * 225000 }))
                .sort((a, b) => b.plays - a.plays)
        };
    });

    const nowMs = Date.now();
    const recent = demoTracks.slice(0, 12).map((t, idx) => ({
        name: t.name,
        artist: t.artist,
        album: t.album,
        ts: new Date(nowMs - idx * 18 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 16),
        source: 'demo'
    }));

    return {
        summary: {
            totalStreams: 12450,
            validStreams: 12450,
            spotifyStreams: 12450,
            lastfmStreams: 12450,
            totalMinutes: 44820,
            totalHours: 747,
            uniqueTracks: 840,
            uniqueArtists: 215,
            totalArtists: 215,
            uniqueAlbums: 310,
            totalAlbums: 310,
            years: years
        },
        yearlyTops,
        monthlyTops: {},
        tracksLookup,
        artistsLookup,
        albumsLookup,
        recent,
        insights: {
            hourly: [120, 85, 45, 20, 10, 15, 45, 190, 340, 480, 560, 620, 690, 710, 740, 820, 910, 1050, 1180, 1120, 980, 840, 560, 315],
            weekdays: [1650, 1780, 1820, 1890, 2110, 1720, 1480],
            streaks: {
                longestDays: 24,
                longestStart: '2024-06-01',
                longestEnd: '2024-06-24',
                topDayDate: '2025-08-14',
                topDayStreams: 92,
                totalActiveDays: 680
            },
            loyalty: demoArtists.slice(0, 8).map(a => ({
                name: a.name,
                yearsCount: Object.keys(a.byYear || {}).length,
                yearsList: Object.keys(a.byYear || {}),
                totalStreams: a.plays
            })),
            forgottenGems: demoTracks.slice(3, 9).map(t => ({
                name: t.name,
                artist: t.artist,
                peakYear: '2022',
                peakCount: 65,
                totalCount: t.plays,
                lastPlayed: '2025-11-10'
            }))
        }
    };
}
window.buildDemoDatabase = buildDemoDatabase;

// Acceso al Modo Dueño disponible solo para la cuenta Last.fm verificada
let secretLogoTapCount = 0;
let secretLogoTapTimer = null;
function handleSecretLogoTap(e) {
    if (e) e.preventDefault();
    secretLogoTapCount++;
    clearTimeout(secretLogoTapTimer);
    if (secretLogoTapCount >= 5) {
        secretLogoTapCount = 0;
        promptOwnerUnlock();
    } else {
        secretLogoTapTimer = setTimeout(() => {
            secretLogoTapCount = 0;
        }, 2200);
    }
}
window.handleSecretLogoTap = handleSecretLogoTap;

function promptOwnerUnlock() {
    if (!isAppOwner()) {
        alert('Para acceder al Modo Dueño, inicia sesión con la cuenta de Last.fm autorizada.');
        return;
    }
    if (confirm('El Modo Dueño está activo.\n¿Deseas cerrar sesión?')) {
        handleLogout();
    }
}
window.promptOwnerUnlock = promptOwnerUnlock;

// ----------------------------------------------------
// SISTEMA DE SOLICITUD Y APROBACIÓN ADMIN (CURADOR & WRAPPED)
// ----------------------------------------------------
const ACCESS_REQUESTS_KEY = 'tunetracker_access_requests_v1';
let accessRequestsState = null;

function getAccessRequestsState() {
    if (accessRequestsState) return accessRequestsState;
    try {
        const raw = localStorage.getItem(ACCESS_REQUESTS_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed.users === 'object') {
                accessRequestsState = parsed;
                return accessRequestsState;
            }
        }
    } catch (e) {}
    accessRequestsState = { users: {} };
    return accessRequestsState;
}

function saveAccessRequestsLocal() {
    try {
        localStorage.setItem(ACCESS_REQUESTS_KEY, JSON.stringify(getAccessRequestsState()));
    } catch (e) {}
}

async function syncAccessRequestsFromCloud(forceRender = false) {
    const local = getAccessRequestsState();
    let remoteUsers = null;

    // 1. Pull from Firebase Firestore
    try {
        if (firestoreDb && !isFirestoreBlocked) {
            const docSnap = await firestoreDb.collection('spotitracker_profile').doc('access_requests').get();
            if (docSnap.exists && docSnap.data()?.users) {
                remoteUsers = docSnap.data().users;
            }
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }

    // 2. Pull from Supabase if available
    if (!remoteUsers && typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
        try {
            const res = await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile?id=eq.access_requests&select=state`, {
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
                }
            });
            if (res.ok) {
                const rows = await res.json();
                if (rows?.[0]?.state?.users) {
                    remoteUsers = rows[0].state.users;
                }
            }
        } catch (e) {}
    }

    if (remoteUsers && typeof remoteUsers === 'object') {
        Object.entries(remoteUsers).forEach(([uKey, rEntry]) => {
            const lEntry = local.users[uKey];
            if (!lEntry || !lEntry.updatedAt || (rEntry.updatedAt && rEntry.updatedAt >= lEntry.updatedAt)) {
                local.users[uKey] = rEntry;
            }
        });
        saveAccessRequestsLocal();
    }

    updateFeatureAccessBadges();
    if (forceRender) {
        renderAdminRequestsList();
    }
}
window.syncAccessRequestsFromCloud = syncAccessRequestsFromCloud;

async function pushAccessRequestsToCloud() {
    saveAccessRequestsLocal();
    updateFeatureAccessBadges();
    const stateObj = getAccessRequestsState();
    const payload = {
        id: 'access_requests',
        user_id: 'admin_requests',
        state: stateObj,
        updated_at: new Date().toISOString()
    };

    try {
        if (firestoreDb && !isFirestoreBlocked) {
            await firestoreDb.collection('spotitracker_profile').doc('access_requests').set({
                users: stateObj.users,
                updated_at: payload.updated_at
            }, { merge: true });
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }

    if (typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
        try {
            await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates'
                },
                body: JSON.stringify(payload)
            });
        } catch (e) {}
    }
}

const AUTH_ACCOUNTS_KEY = 'tunetracker_auth_accounts_v1';
const AUTH_SESSION_KEY = 'tunetracker_auth_user';

function getCurrentAuthUser() {
    try {
        const raw = localStorage.getItem(AUTH_SESSION_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return (parsed && parsed.username) ? parsed : null;
    } catch (e) {
        return null;
    }
}
window.getCurrentAuthUser = getCurrentAuthUser;

function setCurrentAuthUser(sessionObj) {
    if (!sessionObj) {
        localStorage.removeItem(AUTH_SESSION_KEY);
        return;
    }
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(sessionObj));
}

function getLocalAuthAccounts() {
    try {
        const raw = localStorage.getItem(AUTH_ACCOUNTS_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
        return {};
    }
}

function saveLocalAuthAccount(usernameKey, accountObj) {
    const accounts = getLocalAuthAccounts();
    accounts[usernameKey] = accountObj;
    try {
        localStorage.setItem(AUTH_ACCOUNTS_KEY, JSON.stringify(accounts));
    } catch (e) {}
}

function toHex(buffer) {
    return Array.from(new Uint8Array(buffer)).map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    }
    return bytes;
}

function generateSaltHex(byteLength = 16) {
    const arr = new Uint8Array(byteLength);
    window.crypto.getRandomValues(arr);
    return toHex(arr);
}

async function hashPasswordWithSalt(password, saltHex) {
    if (window.crypto && window.crypto.subtle) {
        const enc = new TextEncoder();
        const keyMaterial = await window.crypto.subtle.importKey(
            'raw',
            enc.encode(password),
            'PBKDF2',
            false,
            ['deriveBits']
        );
        const bits = await window.crypto.subtle.deriveBits(
            {
                name: 'PBKDF2',
                salt: fromHex(saltHex),
                iterations: 100000,
                hash: 'SHA-256'
            },
            keyMaterial,
            256
        );
        return toHex(bits);
    }
    // Fallback determinista si WebCrypto subtle no está disponible
    let h = 2166136261;
    const input = `${saltHex}:${password}`;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
}

async function fetchAuthAccountFromCloud(usernameKey) {
    const docId = `auth_user_${usernameKey}`;
    try {
        if (typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
            const res = await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile?id=eq.${encodeURIComponent(docId)}&select=state`, {
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
                }
            });
            if (res.ok) {
                const rows = await res.json();
                if (rows?.[0]?.state?.usernameKey) {
                    return rows[0].state;
                }
            }
        }
    } catch (e) {}

    try {
        if (firestoreDb && !isFirestoreBlocked) {
            const docSnap = await firestoreDb.collection('spotitracker_profile').doc(docId).get();
            if (docSnap.exists && docSnap.data()?.usernameKey) {
                return docSnap.data();
            }
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }
    return null;
}

async function pushAuthAccountToCloud(usernameKey, accountObj) {
    const docId = `auth_user_${usernameKey}`;
    const payload = {
        id: docId,
        user_id: usernameKey,
        state: accountObj,
        updated_at: new Date().toISOString()
    };

    try {
        if (typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
            await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates'
                },
                body: JSON.stringify(payload)
            });
        }
    } catch (e) {}

    try {
        if (firestoreDb && !isFirestoreBlocked) {
            await firestoreDb.collection('spotitracker_profile').doc(docId).set(accountObj, { merge: true });
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }
}

function getCurrentNormalizedUser() {
    const u = (localStorage.getItem('lastfm_user') || '').trim();
    if (u) return { raw: u, key: u.toLowerCase() };
    const authUser = getCurrentAuthUser();
    if (authUser && authUser.username) {
        return { raw: authUser.username, key: authUser.username.toLowerCase() };
    }
    return { raw: '', key: '' };
}

function getUserFeatureStatus(feature) {
    if (isAppOwner()) return 'approved';
    if (isDemoMode()) return 'demo_blocked';
    const { key } = getCurrentNormalizedUser();
    if (!key) return 'none';
    const st = getAccessRequestsState();
    return st.users?.[key]?.[feature] || 'none';
}

function updateFeatureAccessBadges() {
    const isOwner = isAppOwner();
    const isDemo = isDemoMode();

    const curatorBadge = document.getElementById('badge-access-curator');
    const wrappedBadge = document.getElementById('badge-access-wrapped');
    const bentoCuratorBadge = document.getElementById('bento-curator-badge');
    const adminPendingBadge = document.getElementById('badge-admin-pending-count');

    const formatBadge = (el, status) => {
        if (!el) return;
        if (isOwner || status === 'approved') {
            el.className = 'badge rounded-pill bg-success bg-opacity-25 text-success border border-success border-opacity-25';
            el.textContent = '✓ Activo';
        } else if (status === 'pending') {
            el.className = 'badge rounded-pill bg-warning bg-opacity-25 text-warning border border-warning border-opacity-25';
            el.textContent = '⏳ Pendiente';
        } else {
            el.className = 'badge rounded-pill bg-secondary bg-opacity-25 text-secondary';
            el.textContent = '🔒 Solicitar';
        }
    };

    if (!isDemo) {
        const curStatus = getUserFeatureStatus('curator');
        const wrpStatus = getUserFeatureStatus('wrapped');
        formatBadge(curatorBadge, curStatus);
        formatBadge(wrappedBadge, wrpStatus);
        if (bentoCuratorBadge) {
            if (isOwner || curStatus === 'approved') {
                bentoCuratorBadge.textContent = 'CURADOR';
                bentoCuratorBadge.style.background = 'rgba(255, 255, 255, 0.08)';
                bentoCuratorBadge.style.color = '#a1a1aa';
            } else if (curStatus === 'pending') {
                bentoCuratorBadge.textContent = '⏳ PENDIENTE';
                bentoCuratorBadge.style.background = 'rgba(251, 191, 36, 0.18)';
                bentoCuratorBadge.style.color = '#fbbf24';
            } else {
                bentoCuratorBadge.textContent = '🔒 SOLICITAR';
                bentoCuratorBadge.style.background = 'rgba(168, 85, 247, 0.2)';
                bentoCuratorBadge.style.color = '#e9d5ff';
            }
        }
    }

    if (isOwner && adminPendingBadge) {
        const st = getAccessRequestsState();
        let pendingCount = 0;
        Object.values(st.users || {}).forEach(u => {
            if (u.curator === 'pending') pendingCount++;
            if (u.wrapped === 'pending') pendingCount++;
        });
        if (pendingCount > 0) {
            adminPendingBadge.textContent = `${pendingCount} nueva${pendingCount === 1 ? '' : 's'}`;
            adminPendingBadge.className = 'badge rounded-pill bg-danger text-white fw-bold';
        } else {
            adminPendingBadge.textContent = 'Al día';
            adminPendingBadge.className = 'badge rounded-pill bg-secondary bg-opacity-25 text-secondary';
        }
    }
}

function openFeatureRequestModal(feature) {
    const modalEl = document.getElementById('featureRequestModal');
    const body = document.getElementById('feature-request-modal-body');
    if (!modalEl || !body) return;

    const { raw } = getCurrentNormalizedUser();
    const status = getUserFeatureStatus(feature);
    const isCurator = feature === 'curator';
    const title = isCurator ? 'Curador de Playlists Semestrales' : 'Wrapped & Pistas Musicales';
    const icon = isCurator ? 'fa-wand-magic-sparkles text-primary' : 'fa-gift text-warning';
    const desc = isCurator
        ? 'Selecciona y organiza tus mejores ~25 canciones de cada semestre con filtros inteligentes.'
        : 'Descubre pistas quincenales sobre tus artistas y canciones rumbo a tu Wrapped anual.';

    body.innerHTML = `
        <div class="mb-3 d-inline-flex align-items-center justify-content-center rounded-circle" style="width: 68px; height: 68px; background: rgba(168, 85, 247, 0.14); border: 1px solid rgba(168, 85, 247, 0.35);">
            <i class="fa-solid ${icon} fs-2"></i>
        </div>
        <h5 class="fw-bold text-white mb-1">${title}</h5>
        <p class="text-secondary small mb-3">${desc}</p>

        <div class="p-3 rounded-3 border border-secondary border-opacity-20 mb-3 text-start" style="background: rgba(255,255,255,0.02); font-size: 0.78rem;">
            <div class="d-flex align-items-center justify-content-between mb-1">
                <span class="text-secondary">Usuario solicitante:</span>
                <strong class="text-white">@${escapeHtml(raw || 'Invitado')}</strong>
            </div>
            <div class="d-flex align-items-center justify-content-between">
                <span class="text-secondary">Estado del acceso:</span>
                ${status === 'pending'
                    ? '<span class="badge bg-warning bg-opacity-20 text-warning border border-warning border-opacity-30">⏳ Pendiente de aprobación</span>'
                    : '<span class="badge bg-secondary bg-opacity-25 text-secondary">🔒 Requiere autorización del Admin</span>'}
            </div>
        </div>

        ${status === 'pending' ? `
            <div class="alert alert-warning py-2 px-3 small mb-3" style="font-size: 0.76rem; background: rgba(251, 191, 36, 0.1); border-color: rgba(251, 191, 36, 0.3); color: #fde68a;">
                <i class="fa-regular fa-clock me-1"></i>Tu solicitud ya fue enviada al administrador. En cuanto la apruebe, tendrás acceso inmediato.
            </div>
            <button type="button" class="btn btn-brand w-100 rounded-pill py-2 fw-semibold" onclick="checkMyApprovalNow('${feature}')">
                <i class="fa-solid fa-arrows-rotate me-1.5"></i>Verificar si ya fui aprobado
            </button>
        ` : `
            <button type="button" class="btn btn-brand w-100 rounded-pill py-2.5 fw-bold shadow" onclick="submitFeatureAccessRequest('${feature}')">
                <i class="fa-solid fa-paper-plane me-1.5"></i>Solicitar Acceso al Administrador
            </button>
        `}
    `;

    bootstrap.Modal.getOrCreateInstance(modalEl).show();
}
window.openFeatureRequestModal = openFeatureRequestModal;

async function submitFeatureAccessRequest(feature) {
    const { raw, key } = getCurrentNormalizedUser();
    if (!key) {
        alert('Inicia sesión con tu cuenta de usuario para solicitar acceso.');
        return;
    }
    const st = getAccessRequestsState();
    if (!st.users[key]) {
        st.users[key] = { username: raw, curator: 'none', wrapped: 'none', updatedAt: new Date().toISOString() };
    }
    st.users[key].username = raw;
    st.users[key][feature] = 'pending';
    st.users[key].updatedAt = new Date().toISOString();

    await pushAccessRequestsToCloud();
    openFeatureRequestModal(feature);
    if (typeof showEngagementToast === 'function') {
        showEngagementToast('<i class="fa-solid fa-paper-plane text-info"></i>', 'Solicitud Enviada', 'El administrador recibirá tu solicitud para activar esta función.');
    }
}
window.submitFeatureAccessRequest = submitFeatureAccessRequest;

async function checkMyApprovalNow(feature) {
    await syncAccessRequestsFromCloud(false);
    const status = getUserFeatureStatus(feature);
    if (status === 'approved') {
        const modalEl = document.getElementById('featureRequestModal');
        bootstrap.Modal.getInstance(modalEl)?.hide();
        if (feature === 'curator') {
            switchAppView('curator');
        } else {
            openWrappedHintModal(true);
        }
    } else {
        openFeatureRequestModal(feature);
        if (typeof showEngagementToast === 'function') {
            showEngagementToast('<i class="fa-regular fa-clock text-warning"></i>', 'Aún pendiente', 'El administrador todavía no ha aprobado la solicitud.');
        }
    }
}
window.checkMyApprovalNow = checkMyApprovalNow;

async function openAdminRequestsModal() {
    if (!isAppOwner()) return;
    const modalEl = document.getElementById('adminRequestsModal');
    if (!modalEl) return;
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
    renderAdminRequestsList();
    await syncAccessRequestsFromCloud(true);
}
window.openAdminRequestsModal = openAdminRequestsModal;

function renderAdminRequestsList() {
    const container = document.getElementById('admin-requests-list');
    if (!container) return;
    const st = getAccessRequestsState();
    const entries = Object.entries(st.users || {});

    if (entries.length === 0) {
        container.innerHTML = `
            <div class="text-center py-4 text-secondary border border-secondary border-opacity-15 rounded-3" style="background: rgba(255,255,255,0.01);">
                <i class="fa-solid fa-inbox fs-3 mb-2 opacity-50 d-block"></i>
                <span class="small">Aún no hay solicitudes de amigos registradas.</span>
            </div>
        `;
        return;
    }

    entries.sort((a, b) => {
        const aPend = (a[1].curator === 'pending' || a[1].wrapped === 'pending') ? 1 : 0;
        const bPend = (b[1].curator === 'pending' || b[1].wrapped === 'pending') ? 1 : 0;
        if (aPend !== bPend) return bPend - aPend;
        return (b[1].updatedAt || '').localeCompare(a[1].updatedAt || '');
    });

    container.innerHTML = entries.map(([uKey, u]) => {
        const cur = u.curator || 'none';
        const wrp = u.wrapped || 'none';
        const badgeFor = (val) => {
            if (val === 'approved') return '<span class="badge bg-success bg-opacity-25 text-success">✓ Aprobado</span>';
            if (val === 'pending') return '<span class="badge bg-warning text-dark fw-bold">⏳ Solicita Acceso</span>';
            return '<span class="badge bg-secondary bg-opacity-25 text-secondary">Sin acceso</span>';
        };
        return `
            <div class="p-3 rounded-3 border border-secondary border-opacity-20" style="background: rgba(255,255,255,0.03);">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <div class="d-flex align-items-center gap-2">
                        <i class="fa-brands fa-lastfm text-danger"></i>
                        <strong class="text-white" style="font-size: 0.9rem;">@${escapeHtml(u.username || uKey)}</strong>
                    </div>
                    <div class="d-flex gap-1.5">
                        <button type="button" class="btn btn-sm btn-success rounded-pill px-2.5 py-0.5 fw-semibold" style="font-size: 0.70rem;" onclick="adminSetUserFeatureStatus('${escapeJsStr(uKey)}', 'both', 'approved')">
                            ✓ Aprobar Todo
                        </button>
                        <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-2 py-0.5" style="font-size: 0.70rem;" onclick="adminSetUserFeatureStatus('${escapeJsStr(uKey)}', 'both', 'none')" title="Revocar permisos">
                            <i class="fa-solid fa-ban"></i>
                        </button>
                    </div>
                </div>
                <div class="row g-2 pt-2 border-top border-secondary border-opacity-10" style="font-size: 0.75rem;">
                    <div class="col-12 col-sm-6 d-flex align-items-center justify-content-between">
                        <span class="text-secondary"><i class="fa-solid fa-wand-magic-sparkles text-primary me-1"></i>Curador: ${badgeFor(cur)}</span>
                        <button type="button" class="btn btn-sm ${cur === 'approved' ? 'btn-outline-secondary' : 'btn-outline-success'} py-0 px-2 rounded-pill" style="font-size: 0.68rem;" onclick="adminSetUserFeatureStatus('${escapeJsStr(uKey)}', 'curator', '${cur === 'approved' ? 'none' : 'approved'}')">
                            ${cur === 'approved' ? 'Quitar' : 'Aprobar'}
                        </button>
                    </div>
                    <div class="col-12 col-sm-6 d-flex align-items-center justify-content-between">
                        <span class="text-secondary"><i class="fa-solid fa-gift text-warning me-1"></i>Wrapped: ${badgeFor(wrp)}</span>
                        <button type="button" class="btn btn-sm ${wrp === 'approved' ? 'btn-outline-secondary' : 'btn-outline-success'} py-0 px-2 rounded-pill" style="font-size: 0.68rem;" onclick="adminSetUserFeatureStatus('${escapeJsStr(uKey)}', 'wrapped', '${wrp === 'approved' ? 'none' : 'approved'}')">
                            ${wrp === 'approved' ? 'Quitar' : 'Aprobar'}
                        </button>
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

async function adminSetUserFeatureStatus(uKey, feature, newStatus) {
    const st = getAccessRequestsState();
    if (!st.users[uKey]) {
        st.users[uKey] = { username: uKey, curator: 'none', wrapped: 'none', updatedAt: new Date().toISOString() };
    }
    if (feature === 'both') {
        st.users[uKey].curator = newStatus;
        st.users[uKey].wrapped = newStatus;
    } else {
        st.users[uKey][feature] = newStatus;
    }
    st.users[uKey].updatedAt = new Date().toISOString();
    await pushAccessRequestsToCloud();
    renderAdminRequestsList();
}
window.adminSetUserFeatureStatus = adminSetUserFeatureStatus;

async function adminManualGrantAll() {
    const inp = document.getElementById('admin-manual-user-input');
    const raw = inp ? inp.value.trim() : '';
    if (!raw) return;
    const uKey = raw.toLowerCase();
    const st = getAccessRequestsState();
    st.users[uKey] = {
        username: raw,
        curator: 'approved',
        wrapped: 'approved',
        updatedAt: new Date().toISOString()
    };
    if (inp) inp.value = '';
    await pushAccessRequestsToCloud();
    renderAdminRequestsList();
}
window.adminManualGrantAll = adminManualGrantAll;

function applyRoleBasedUI() {
    const isOwner = isAppOwner();
    const isDemo = isDemoMode();

    document.querySelectorAll('.owner-only-element').forEach(el => {
        if (isOwner) el.classList.remove('d-none');
        else el.classList.add('d-none');
    });

    document.querySelectorAll('.non-owner-element').forEach(el => {
        if (!isOwner) el.classList.remove('d-none');
        else el.classList.add('d-none');
    });

    document.querySelectorAll('.demo-hide-element').forEach(el => {
        if (isDemo) el.classList.add('d-none');
        else el.classList.remove('d-none');
    });

    document.querySelectorAll('.demo-only-element').forEach(el => {
        if (isDemo) el.classList.remove('d-none');
        else el.classList.add('d-none');
    });

    updateFeatureAccessBadges();
    if (isOwner && typeof updateSpotifyDrawerBadge === 'function') {
        updateSpotifyDrawerBadge();
    }
    syncAccessRequestsFromCloud(false);
    if (typeof renderPeriodSelectOptions === 'function') {
        renderPeriodSelectOptions(currentRange);
    }
}
window.applyRoleBasedUI = applyRoleBasedUI;

// ----------------------------------------------------
// TIDAL ESTIMATES & CUSTOM STREAM OVERRIDES SYSTEM
// ----------------------------------------------------
let tidalEstimates = null;
let rawDefaultTidalEstimates = null;
let isTidalLoading = false;

function getCustomStreamOverrides() {
    try {
        const raw = localStorage.getItem('spoti_stream_overrides');
        if (raw) {
            const parsed = JSON.parse(raw);
            // Limpieza estricta de artistas removidos de la Era Tidal por solicitud del usuario
            let cleaned = false;
            const blacklist = ['trivium', 'lifecycles', 'death', 'michaeljackson'];
            if (parsed.artists) {
                Object.keys(parsed.artists).forEach(ak => {
                    const normAk = normalizeKey(ak);
                    if (blacklist.includes(normAk)) {
                        delete parsed.artists[ak];
                        cleaned = true;
                    }
                });
            }
            if (parsed.tracks) {
                Object.keys(parsed.tracks).forEach(tk => {
                    const normTk = normalizeKey(tk);
                    if (blacklist.some(b => normTk.includes(b))) {
                        delete parsed.tracks[tk];
                        cleaned = true;
                    }
                });
            }
            if (cleaned) {
                localStorage.setItem('spoti_stream_overrides', JSON.stringify(parsed));
                if (typeof saveProfileState === 'function') {
                    const st = getProfileState();
                    st.streamOverrides = parsed;
                    saveProfileState();
                }
            }
            return parsed;
        }
    } catch (e) {
        console.warn('Error reading spoti_stream_overrides:', e);
    }
    return { tracks: {}, artists: {} };
}

function saveCustomStreamOverridesToStorage(overrides, skipCloudPush = false) {
    try {
        localStorage.setItem('spoti_stream_overrides', JSON.stringify(overrides));
        if (!skipCloudPush && typeof saveProfileState === 'function') {
            const st = getProfileState();
            st.streamOverrides = overrides;
            saveProfileState();
        }
    } catch (e) {
        console.warn('Error saving spoti_stream_overrides:', e);
    }
}

function getCustomOverrideDeltaPlays(yearFilter = null) {
    if (!tidalEstimates || !rawDefaultTidalEstimates) return 0;
    let curSum = 0;
    let defSum = 0;
    Object.values(tidalEstimates.tracks || {}).forEach(t => {
        curSum += yearFilter ? (t.years?.[yearFilter] || 0) : (t.plays || 0);
    });
    Object.values(rawDefaultTidalEstimates.tracks || {}).forEach(t => {
        defSum += yearFilter ? (t.years?.[yearFilter] || 0) : (t.plays || 0);
    });
    return curSum - defSum;
}

function applyCustomOverridesToTidal() {
    if (!rawDefaultTidalEstimates) {
        if (tidalEstimates) {
            rawDefaultTidalEstimates = JSON.parse(JSON.stringify(tidalEstimates));
        } else {
            return;
        }
    }
    if (!isAppOwner()) {
        tidalEstimates = { period: 'Sin Era Tidal', totalPlays: 0, tracks: {}, artists: {} };
        return;
    }
    tidalEstimates = JSON.parse(JSON.stringify(rawDefaultTidalEstimates));
    const overrides = getCustomStreamOverrides();

    // 1. Tracks overrides
    if (overrides.tracks) {
        tidalEstimates.tracks = tidalEstimates.tracks || {};
        Object.entries(overrides.tracks).forEach(([k, ovr]) => {
            const plays = Math.max(0, parseInt(ovr.plays, 10) || 0);
            if (ovr.deleted) {
                delete tidalEstimates.tracks[k];
            } else {
                const existing = tidalEstimates.tracks[k] || {};
                const y25 = ovr.years?.['2025'] !== undefined ? ovr.years['2025'] : Math.round(plays * 0.35);
                const y26 = ovr.years?.['2026'] !== undefined ? ovr.years['2026'] : (plays - y25);
                tidalEstimates.tracks[k] = {
                    name: ovr.name || existing.name || '',
                    artist: ovr.artist || existing.artist || '',
                    album: ovr.album || existing.album || '',
                    plays: plays,
                    years: { "2025": y25, "2026": y26 },
                    months: ovr.months || existing.months || {}
                };
            }
        });
    }

    // 2. Artists overrides
    if (overrides.artists) {
        tidalEstimates.artists = tidalEstimates.artists || {};
        Object.entries(overrides.artists).forEach(([k, ovr]) => {
            const plays = Math.max(0, parseInt(ovr.plays, 10) || 0);
            if (ovr.deleted) {
                delete tidalEstimates.artists[k];
            } else {
                const matchedKey = Object.keys(tidalEstimates.artists).find(ak => normalizeKey(ak) === normalizeKey(k)) || ovr.name || k;
                const existing = tidalEstimates.artists[matchedKey] || {};
                const y25 = ovr.years?.['2025'] !== undefined ? ovr.years['2025'] : Math.round(plays * 0.35);
                const y26 = ovr.years?.['2026'] !== undefined ? ovr.years['2026'] : (plays - y25);
                tidalEstimates.artists[matchedKey] = {
                    plays: plays,
                    years: { "2025": y25, "2026": y26 }
                };
            }
        });
    }
}

async function loadTidalEstimates() {
    if (!isAppOwner()) {
        tidalEstimates = { period: 'Sin Era Tidal', totalPlays: 0, tracks: {}, artists: {} };
        return tidalEstimates;
    }
    if (tidalEstimates) return tidalEstimates;
    if (isTidalLoading) {
        while (isTidalLoading) {
            await new Promise(r => setTimeout(r, 100));
        }
        return tidalEstimates;
    }
    isTidalLoading = true;
    try {
        const res = await fetch('/data/tidal_estimates.json');
        if (res.ok) {
            rawDefaultTidalEstimates = await res.json();
            applyCustomOverridesToTidal();
            if (typeof updateStatStrip === 'function' && (unifiedDb || spotifyDb)) updateStatStrip();
            if (typeof renderCatalogActivityChart === 'function' && (unifiedDb || spotifyDb)) renderCatalogActivityChart(currentRange, unifiedDb || spotifyDb);
            if (currentActiveView === 'profile' && (unifiedDb || spotifyDb)) {
                renderProfileTimeline(unifiedDb || spotifyDb);
                updateProfileHeroStats(lastEngagementInfo, unifiedDb || spotifyDb);
            }
            if (currentActiveView === 'hub' && window.__analysisDb && window.__analysisActiveTab === 'summary') {
                const overviewEl = document.getElementById('analysis-overview');
                if (overviewEl) renderAnalysisSummary(overviewEl);
            }
            console.log('Era Tidal y ajustes cargados correctamente:', tidalEstimates.period);
        }
    } catch (e) {
        console.warn('No se pudo cargar tidal_estimates.json:', e);
    } finally {
        isTidalLoading = false;
    }
    return tidalEstimates;
}

function setCustomStreamOverride(type, name, artist, plays, year2025, year2026) {
    const overrides = getCustomStreamOverrides();
    const p = Math.max(0, parseInt(plays, 10) || 0);
    const y25 = year2025 !== undefined ? parseInt(year2025, 10) : Math.round(p * 0.35);
    const y26 = year2026 !== undefined ? parseInt(year2026, 10) : (p - y25);

    if (type === 'track') {
        const key = `${normalizeKey(name)}:::${normalizeKey(artist || '')}`;
        overrides.tracks = overrides.tracks || {};
        overrides.tracks[key] = {
            name: name,
            artist: artist || '',
            plays: p,
            years: { "2025": y25, "2026": y26 },
            updatedAt: new Date().toISOString()
        };
    } else if (type === 'artist') {
        const key = normalizeKey(name);
        overrides.artists = overrides.artists || {};
        overrides.artists[key] = {
            name: name,
            plays: p,
            years: { "2025": y25, "2026": y26 },
            updatedAt: new Date().toISOString()
        };
    }
    saveCustomStreamOverridesToStorage(overrides);
    applyCustomOverridesToTidal();
}

function removeCustomStreamOverride(type, name, artist) {
    const overrides = getCustomStreamOverrides();
    if (type === 'track') {
        const key = `${normalizeKey(name)}:::${normalizeKey(artist || '')}`;
        if (overrides.tracks) delete overrides.tracks[key];
    } else if (type === 'artist') {
        const key = normalizeKey(name);
        if (overrides.artists) delete overrides.artists[key];
    }
    saveCustomStreamOverridesToStorage(overrides);
    applyCustomOverridesToTidal();
}

function hasCustomStreamOverride(type, name, artist) {
    const overrides = getCustomStreamOverrides();
    if (type === 'track') {
        const key = `${normalizeKey(name)}:::${normalizeKey(artist || '')}`;
        return !!overrides.tracks?.[key];
    } else if (type === 'artist') {
        const key = normalizeKey(name);
        return !!overrides.artists?.[key];
    }
    return false;
}

const CLIENT_ID = '78c1217f07404df7b95cceb3e7cc6657';
const REDIRECT_URI = window.location.origin + '/callback';

function getLastFmCredentials() {
    if (localStorage.getItem('spoti_logged_out') === 'true') {
        return { user: null, key: null };
    }
    const storedUser = localStorage.getItem('lastfm_user');
    const storedKey = localStorage.getItem('lastfm_key');
    if (storedUser && storedUser.trim()) {
        return { user: storedUser.trim(), key: (storedKey && storedKey.trim()) ? storedKey.trim() : DEFAULT_LASTFM_KEY };
    }
    // Para amigos/invitados que no han conectado Last.fm:
    return { user: null, key: null };
}

let accessToken = localStorage.getItem('spotify_access_token') || null;
let currentSource = 'unified'; // 'unified' (Historial Unificado Spotify + Last.fm) | 'spotify' | 'lastfm'
let unifiedDb = null;
let isUnifiedDbLoading = false;
let spotifyDb = null;
let isSpotifyDbLoading = false;
function computeFrontendDedupWindowSec(durAms, durBms, maxWindowSec = 60) {
    const single = (durMs) => {
        const dSec = Math.floor(Number(durMs || 0) / 1000);
        if (dSec > 0 && dSec < 60) {
            return Math.min(maxWindowSec, Math.max(25, dSec - 5));
        }
        return Math.min(maxWindowSec, Math.max(35, Math.floor((dSec || 120) * 0.5)));
    };
    return Math.min(single(durAms), single(durBms));
}

function dedupeScrobbleList(tracks, windowSec = 60) {
    if (!Array.isArray(tracks) || tracks.length === 0) return [];
    const norm = (s) => String(s || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]/g, '');

    const nowPlaying = [];
    const dated = [];
    for (const t of tracks) {
        if (!t) continue;
        if (t['@attr']?.nowplaying === 'true') {
            if (nowPlaying.length === 0) nowPlaying.push(t);
            continue;
        }
        const uts = parseInt(t?.date?.uts || t?.uts, 10) || 0;
        if (uts > 0) dated.push({ t, uts });
    }

    dated.sort((a, b) => a.uts - b.uts);
    const lastSeenByTrack = new Map();
    const kept = [];

    for (const { t, uts } of dated) {
        const artistName = typeof t.artist === 'string'
            ? t.artist
            : (t.artist?.['#text'] || t.artist?.name || '');
        const key = `${norm(t.name)}:::${norm(artistName)}`;
        const prev = lastSeenByTrack.get(key);
        const durMs = Number(t.duration_ms || 0);
        const effectiveWindow = computeFrontendDedupWindowSec(durMs, prev?.durMs || 0, windowSec);
        if (prev !== undefined && (uts - prev.uts) <= effectiveWindow) {
            continue;
        }
        lastSeenByTrack.set(key, { uts, durMs });
        kept.push(t);
    }

    kept.sort((a, b) => {
        const ub = parseInt(b.date?.uts || b.uts, 10) || 0;
        const ua = parseInt(a.date?.uts || a.uts, 10) || 0;
        return ub - ua;
    });

    return [...nowPlaying, ...kept];
}

let lastFmRecentDelta = (() => {
    try {
        const raw = localStorage.getItem('tunetracker_delta_cache');
        if (raw) {
            const arr = JSON.parse(raw);
            if (Array.isArray(arr)) {
                const sorted = dedupeScrobbleList(arr, 60);
                try { localStorage.setItem('tunetracker_delta_cache', JSON.stringify(sorted)); } catch (_) {}
                return sorted;
            }
        }
    } catch (e) {}
    return [];
})();
let hasFetchedLastFmDelta = false;
let hasSyncedFullDeltaThisSession = false;
let currentRange = 'overall'; // 'overall', 'year-YYYY', 'month-YYYY-M' o Last.fm periods
let currentType = 'tracks';  // tracks, artists, albums, recent
let currentLimit = 50;
let userProfileData = null;
let currentLoadedItems = []; // Para compartir en tarjeta

// Fallback visual inline para carátulas sin internet (0 peticiones de red, previene bucles)
const FALLBACK_ART_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 40 40' width='40' height='40'%3E%3Crect width='40' height='40' fill='%231c1c24' rx='6'/%3E%3Cpath d='M16 14v12l10-6z' fill='%2364748b'/%3E%3C/svg%3e";

function safeImgError(img) {
    if (!img) return;
    img.onerror = null; // Rompe de inmediato cualquier bucle de reintento
    img.src = FALLBACK_ART_SVG;
}
window.safeImgError = safeImgError;

// Fallback visual para avatares de usuario (perfil siempre nítido, sin icono roto)
const DEFAULT_AVATAR_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 44 44' width='44' height='44'%3E%3Crect width='44' height='44' fill='%2318181c' rx='22'/%3E%3Ccircle cx='22' cy='16' r='6' fill='%23a855f7'/%3E%3Cpath d='M10 34c0-5 5.5-8 12-8s12 3 12 8z' fill='%23a855f7'/%3E%3C/svg%3e";

function safeAvatarError(img) {
    if (!img) return;
    img.onerror = null;
    img.src = DEFAULT_AVATAR_SVG;
}
window.safeAvatarError = safeAvatarError;

function showUpdateNotification() {
    const toast = document.getElementById('update-toast');
    if (toast) {
        toast.classList.remove('d-none');
        toast.classList.add('d-flex');
    }
}
window.showUpdateNotification = showUpdateNotification;

// PWA: Registrar Service Worker con detección de actualizaciones
if ('serviceWorker' in navigator) {
    const hadInitialController = Boolean(navigator.serviceWorker.controller);
    const justUpdated = sessionStorage.getItem('tunetracker_just_updated') === '1';
    if (justUpdated) sessionStorage.removeItem('tunetracker_just_updated');

    let updateToastShown = false;
    const triggerUpdateBanner = () => {
        if (!hadInitialController || justUpdated || updateToastShown) return;
        updateToastShown = true;
        showUpdateNotification();
    };

    navigator.serviceWorker.addEventListener('controllerchange', triggerUpdateBanner);

    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js').then((registration) => {
            if (registration.waiting && hadInitialController) {
                triggerUpdateBanner();
            }

            // Actualizaciones en vivo: buscar nueva versión periódicamente y al volver a la app
            const checkForAppUpdate = () => { if (navigator.onLine) registration.update().catch(() => {}); };
            setTimeout(checkForAppUpdate, 2500);
            setInterval(checkForAppUpdate, 60000);
            document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForAppUpdate(); });
            window.addEventListener('focus', checkForAppUpdate);

            registration.onupdatefound = () => {
                const installingWorker = registration.installing;
                if (installingWorker) {
                    installingWorker.onstatechange = () => {
                        if (installingWorker.state === 'installed' && hadInitialController) {
                            triggerUpdateBanner();
                        }
                    };
                }
            };
        }).catch(err => {
            console.log('SW registration error:', err);
        });
    });
}

// Elementos DOM
const loginView = document.getElementById('login-view');
const dashboardView = document.getElementById('dashboard-view');
const navActions = document.getElementById('nav-actions');
const desktopNavTabs = document.getElementById('desktop-nav-tabs');
const userImg = document.getElementById('user-img');
const drawerUserImg = document.getElementById('drawer-user-img');
const drawerUserName = document.getElementById('drawer-user-name');
const drawerUserFollowers = document.getElementById('drawer-user-followers');
const btnLogin = document.getElementById('btn-login');
const statsList = document.getElementById('stats-list');
const loader = document.getElementById('loader');
const currentlyPlayingContainer = document.getElementById('currently-playing-container');

// Toolbar Desplegables DOM
const selectDataSource = document.getElementById('select-data-source');
const selectTimePeriod = document.getElementById('select-time-period');
const selectMonth = document.getElementById('select-month');
const selectLimit = document.getElementById('select-page-size') || document.getElementById('select-limit');
const customDatePickerContainer = document.getElementById('custom-date-container') || document.getElementById('custom-date-picker-container');
const inputDateFrom = document.getElementById('input-date-from');
const inputDateTo = document.getElementById('input-date-to');
const btnSwapDates = document.getElementById('btn-swap-dates');
const btnApplyCustomDates = document.getElementById('btn-apply-custom-dates');

// Playlist Curator DOM
const playlistCuratorModalEl = document.getElementById('playlistCuratorModal');
const btnOpenCuratorNav = document.getElementById('btn-open-curator-nav');
const menuOpenCurator = document.getElementById('menu-open-curator');
const curatorCycleSelect = document.getElementById('curator-cycle-select');
const curatorCyclePrev = document.getElementById('curator-cycle-prev');
const curatorCycleNext = document.getElementById('curator-cycle-next');
const curatorCycleStateBadge = document.getElementById('curator-cycle-state-badge');
const curatorPlaylistName = document.getElementById('curator-playlist-name');
const curatorBtnSaveCloud = document.getElementById('curator-btn-save-cloud');
const curatorBtnSaveCloudLabel = document.getElementById('curator-btn-save-cloud-label');
const curatorTargetCount = document.getElementById('curator-target-count');
const curatorTargetMinus = document.getElementById('curator-target-minus');
const curatorTargetPlus = document.getElementById('curator-target-plus');
const curatorExcludePast = document.getElementById('curator-exclude-past');
const curatorPeriodBadge = document.getElementById('curator-period-badge');
const curatorCounterBadge = document.getElementById('curator-counter-badge');
const curatorTabSelected = document.getElementById('curator-tab-selected');
const curatorTabBench = document.getElementById('curator-tab-bench');
const curatorSelectedNum = document.getElementById('curator-selected-num');
const curatorBenchNum = document.getElementById('curator-bench-num');
const curatorSelectedView = document.getElementById('curator-selected-view');
const curatorBenchView = document.getElementById('curator-bench-view');
const curatorSelectedList = document.getElementById('curator-selected-list');
const curatorBenchList = document.getElementById('curator-bench-list');
const curatorBenchSearch = document.getElementById('curator-bench-search');
const curatorBtnCopy = document.getElementById('curator-btn-copy');
const curatorBtnClear = document.getElementById('curator-btn-clear');
const curatorBtnSaveDraft = document.getElementById('curator-btn-save-draft');
const curatorBtnDeleteDraft = document.getElementById('curator-btn-delete-draft');
const curatorDraftAutosave = document.getElementById('curator-draft-autosave');
const curatorDraftStatus = document.getElementById('curator-draft-status');

// Stat Strip DOM
const statStrip = document.getElementById('stat-strip');
const stripPlaycount = document.getElementById('strip-playcount');
const stripHoursWrapper = document.getElementById('strip-hours-wrapper');
const stripTimeToggle = document.getElementById('strip-time-toggle');
const stripHours = document.getElementById('strip-hours');
const stripHoursUnit = document.getElementById('strip-hours-unit');
const stripArtists = document.getElementById('strip-artists');
const stripAlbums = document.getElementById('strip-albums');
const stripDailyAvgWrapper = document.getElementById('strip-daily-avg-wrapper');
const stripDailyAvg = document.getElementById('strip-daily-avg');
let stripTimeInMinutes = false;
let stripHoursValue = 0;
let stripMinutesValue = 0;

function renderStripTimeValue() {
    if (!stripHours || !stripHoursUnit || !stripTimeToggle) return;

    const displayedValue = stripTimeInMinutes ? stripMinutesValue : stripHoursValue;
    const displayedUnit = stripTimeInMinutes ? 'minutos' : 'horas';
    stripHours.textContent = displayedValue.toLocaleString('es-ES');
    stripHoursUnit.textContent = stripTimeInMinutes ? 'min' : 'h';
    stripTimeToggle.setAttribute('aria-pressed', String(stripTimeInMinutes));
    stripTimeToggle.setAttribute(
        'aria-label',
        `Tiempo total: ${displayedValue.toLocaleString('es-ES')} ${displayedUnit}. Haz clic para ver ${stripTimeInMinutes ? 'horas' : 'minutos'}`
    );
}

if (stripTimeToggle) {
    stripTimeToggle.addEventListener('click', () => {
        stripTimeInMinutes = !stripTimeInMinutes;
        renderStripTimeValue();
    });
}

// PWA Update DOM
const updateToast = document.getElementById('update-toast');
const btnApplyUpdate = document.getElementById('btn-apply-update');
const menuForceUpdate = document.getElementById('menu-force-update');

// Last.fm Drawer DOM
const drawerLastFmStatus = document.getElementById('drawer-lastfm-status');

// Menu Drawer Items
const filterSearchInput = document.getElementById('filter-search-input');
const menuOpenHabits = document.getElementById('menu-open-habits');
const menuOpenForgotten = document.getElementById('menu-open-forgotten');
const menuOpenVersus = document.getElementById('menu-open-versus');
const menuOpenRecords = document.getElementById('menu-open-records');
const menuSavePlaylist = document.getElementById('menu-save-playlist');
const menuOpenShare = document.getElementById('menu-open-share');
const menuLastFmConnect = document.getElementById('menu-lastfm-connect');
const menuGdriveConnect = document.getElementById('menu-gdrive-connect');
const gdriveModalEl = document.getElementById('gdriveModal');
const gdriveStatusCard = document.getElementById('gdrive-status-card');
const gdriveStatusTitle = document.getElementById('gdrive-status-title');
const gdriveStatusDesc = document.getElementById('gdrive-status-desc');
const gdriveSyncBadge = document.getElementById('gdrive-sync-badge');
const drawerGdriveStatus = document.getElementById('drawer-gdrive-status');
const curatorBtnCloud = document.getElementById('curator-btn-cloud');
const curatorCloudLabel = document.getElementById('curator-cloud-label');
const gdriveClientIdInput = document.getElementById('gdrive-client-id-input');
const btnGdriveSaveId = document.getElementById('btn-gdrive-save-id');
const btnGdriveAuth = document.getElementById('btn-gdrive-auth');
const btnGdriveAuthText = document.getElementById('btn-gdrive-auth-text');
const btnGdriveUpload = document.getElementById('btn-gdrive-upload');
const btnGdriveDownload = document.getElementById('btn-gdrive-download');
const btnGdriveLogout = document.getElementById('btn-gdrive-logout');
const gdriveAutosyncToggle = document.getElementById('gdrive-autosync-toggle');
const gdriveAlert = document.getElementById('gdrive-alert');
const menuInstallApp = document.getElementById('menu-install-app');
const menuLogout = document.getElementById('menu-logout');

// Share Modal Elements
const shareCardModal = document.getElementById('shareCardModal');
const btnDownloadCard = document.getElementById('btn-download-card');

// Botones de instalación PWA
let deferredPrompt = null;
const btnInstallLogin = document.getElementById('btn-install-login');
const btnInstallFab = document.getElementById('btn-install-fab');
const installModalEl = document.getElementById('installModal');

window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
});

async function triggerInstallFlow() {
    if (deferredPrompt) {
        deferredPrompt.prompt();
        const { outcome } = await deferredPrompt.userChoice;
        if (outcome === 'accepted') {
            if (btnInstallLogin) btnInstallLogin.classList.add('d-none');
            if (btnInstallFab) btnInstallFab.classList.add('d-none');
        }
        deferredPrompt = null;
    } else {
        const modal = bootstrap.Modal.getOrCreateInstance(installModalEl);
        modal.show();
    }
}

// ----------------------------------------------------
// UTILIDADES
// ----------------------------------------------------

function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}
window.escapeHtml = escapeHtml;

function escapeJsStr(str) {
    if (!str) return '';
    return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;');
}
window.escapeJsStr = escapeJsStr;

function formatNumber(num) {
    if (!num) return '0';
    const n = parseInt(num, 10);
    if (isNaN(n)) return '0';
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
    return n.toLocaleString();
}

function normalizeKey(str) {
    return (str || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function formatDate(timestampUTS) {
    if (!timestampUTS) return '';
    const date = new Date(parseInt(timestampUTS, 10) * 1000);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();
    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    const isYesterday = date.toDateString() === yesterday.toDateString();

    const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (isToday) return `Hoy, ${time}`;
    if (isYesterday) return `Ayer, ${time}`;
    return `${date.toLocaleDateString([], { day: '2-digit', month: 'short' })}, ${time}`;
}

const MONTH_NAMES = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
];
const MONTH_SHORT_NAMES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function getThisWeekDateRange() {
    const now = new Date();
    const dayOfWeek = (now.getDay() + 6) % 7; // 0=Lun, 1=Mar, ..., 6=Dom
    const monday = new Date(now);
    monday.setDate(now.getDate() - dayOfWeek);
    monday.setHours(0, 0, 0, 0);
    const sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);
    const pad = n => String(n).padStart(2, '0');
    const fStr = `${monday.getFullYear()}-${pad(monday.getMonth() + 1)}-${pad(monday.getDate())}`;
    const tStr = `${sunday.getFullYear()}-${pad(sunday.getMonth() + 1)}-${pad(sunday.getDate())}`;
    return {
        fromD: fStr,
        toD: tStr,
        fromUTS: Math.floor(monday.getTime() / 1000),
        toUTS: Math.floor(sunday.getTime() / 1000)
    };
}

function getLastMonthInfo() {
    const now = new Date();
    const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const prevY = String(prevMonthDate.getFullYear());
    const prevM = String(prevMonthDate.getMonth() + 1);
    const paddedM = prevM.padStart(2, '0');
    const ym = `${prevY}-${paddedM}`;
    const lastDay = new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth() + 1, 0).getDate();
    return {
        prevY,
        prevM,
        ym,
        fromD: `${ym}-01`,
        toD: `${ym}-${String(lastDay).padStart(2, '0')}`
    };
}

function getLast6MonthsRange() {
    const now = new Date();
    const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1);
    const pad = n => String(n).padStart(2, '0');
    const fromD = `${sixMonthsAgo.getFullYear()}-${pad(sixMonthsAgo.getMonth() + 1)}-01`;
    const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    const toD = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(lastDay)}`;
    return { fromD, toD };
}

function isDeltaItemInCurrentRange(t, range = currentRange) {
    if (!t) return false;
    let uts = t._uts;
    let isoD = t._isoD;
    let dtYear = t._year;
    let dtMonth = t._month;

    if (uts === undefined) {
        if (!t.date?.uts) return false;
        uts = parseInt(t.date.uts, 10);
        const d = new Date(uts * 1000);
        isoD = d.toISOString().slice(0, 10);
        dtYear = String(d.getFullYear());
        dtMonth = `${dtYear}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        t._uts = uts;
        t._isoD = isoD;
        t._year = dtYear;
        t._month = dtMonth;
        t._normName = normalizeKey(t.name || '');
        t._normArtist = normalizeKey(t.artist ? (t.artist['#text'] || t.artist.name || '') : '');
        t._normAlbum = normalizeKey(t.album ? (t.album['#text'] || t.album.name || '') : '');
    }

    if (!range || range === 'overall' || range === 'era-lastfm') return true;
    if (range === 'this-week' || range === '7day') {
        const { fromUTS, toUTS } = getThisWeekDateRange();
        return uts >= fromUTS && uts <= toUTS;
    }
    if (range === 'last-month' || range === '1month') {
        const lm = getLastMonthInfo();
        return dtMonth === lm.ym;
    }
    if (range === 'last-6-months' || range === '6month') {
        const { fromD, toD } = getLast6MonthsRange();
        return isoD >= fromD && isoD <= toD;
    }
    if (range === 'current-month') {
        const now = new Date();
        const curYM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        return dtMonth === curYM;
    }
    if (range === '4weeks') {
        const now = new Date();
        const fourWeeksAgo = new Date(now.getTime() - (28 * 24 * 60 * 60 * 1000));
        return isoD >= fourWeeksAgo.toISOString().slice(0, 10) && isoD <= now.toISOString().slice(0, 10);
    }
    if (range.startsWith('year-')) {
        return dtYear === range.replace('year-', '');
    }
    if (range.startsWith('month-')) {
        const parts = range.replace('month-', '').split('-');
        const rY = parts[0];
        const rM = parts[1];
        const targetYM = `${rY}-${String(parseInt(rM, 10)).padStart(2, '0')}`;
        return dtMonth === targetYM;
    }
    if (range.startsWith('dates_')) {
        const [fromD, toD] = range.replace('dates_', '').split('_to_');
        return isoD >= fromD && isoD <= toD;
    }
    return false;
}

function renderPeriodSelectOptions(selectedVal = currentRange || 'overall') {
    const sel = document.getElementById('select-time-period');
    if (!sel) return;
    const isOwner = isAppOwner();

    // Si el usuario no es admin y está seleccionada una era, resetear a 'overall'
    if (!isOwner && (selectedVal === 'era-spotify' || selectedVal === 'era-tidal' || selectedVal === 'era-lastfm' || selectedVal === 'era-live')) {
        selectedVal = 'overall';
        currentRange = 'overall';
    }

    // Normalizar valores legacy si existían
    if (selectedVal === '7day') selectedVal = 'this-week';
    if (selectedVal === '1month') selectedVal = 'last-month';
    if (selectedVal === '6month') selectedVal = 'last-6-months';
    if (selectedVal === 'era-lastfm') selectedVal = 'era-live';

    const years = window.TuneTrackerStats
        ? window.TuneTrackerStats.getAvailableYears(unifiedDb, lastFmRecentDelta)
        : Array.from({ length: Math.max(1, new Date().getFullYear() - 2019 + 1) }, (_, i) => String(new Date().getFullYear() - i));

    const yearOptionsHtml = years.map(y =>
        `<option value="year-${y}" ${selectedVal === `year-${y}` ? 'selected' : ''}>Año ${y}</option>`
    ).join('\n            ');

    sel.innerHTML = `
        <optgroup label="⚡ Rápido">
            <option value="this-week" ${selectedVal === 'this-week' ? 'selected' : ''}>Esta semana (su semana respectiva)</option>
            <option value="last-month" ${selectedVal === 'last-month' ? 'selected' : ''}>Mes pasado</option>
            <option value="last-6-months" ${selectedVal === 'last-6-months' ? 'selected' : ''}>Hace 6 meses</option>
            <option value="overall" ${selectedVal === 'overall' ? 'selected' : ''}>Histórico Total</option>
        </optgroup>
        <optgroup label="⚙️ Avanzado">
            ${isOwner ? `
            <option value="era-spotify" class="owner-only-element" ${selectedVal === 'era-spotify' ? 'selected' : ''}>Era Spotify (2019 - Ago 2025)</option>
            <option value="era-tidal" class="owner-only-element" ${selectedVal === 'era-tidal' ? 'selected' : ''}>Era Tidal (Ago 2025 - Jul 2026 ≈)</option>
            <option value="era-live" class="owner-only-element" ${selectedVal === 'era-live' ? 'selected' : ''}>Nueva Era Streaming (Ago 2025 - Hoy)</option>
            ` : ''}
            ${yearOptionsHtml}
            <option value="custom" ${selectedVal === 'custom' || (selectedVal && selectedVal.startsWith('dates_')) ? 'selected' : ''}>Rango de Fechas...</option>
        </optgroup>
    `;
    sel.value = selectedVal;
}
window.renderPeriodSelectOptions = renderPeriodSelectOptions;

function getRangeLabel(range) {
    if (range === 'this-week' || range === '7day') return 'Esta semana';
    if (range === 'last-month' || range === '1month') return 'Mes pasado';
    if (range === 'last-6-months' || range === '6month') return 'Hace 6 meses';
    if (range === 'current-month') return 'Este Mes';
    if (range === '4weeks') return 'Últimas 4 Semanas';
    if (range === 'era-spotify') return 'Era Spotify (2019 - Ago 2025)';
    if (range === 'era-tidal') return 'Era Tidal (Ago 2025 - Jul 2026 ≈ Estimado)';
    if (range === 'era-live' || range === 'era-lastfm') return 'Nueva Era / Streaming (Ago 2025 - Actualidad)';
    if (range && range.startsWith('dates_')) {
        const [fromD, toD] = range.replace('dates_', '').split('_to_');
        const [fy, fm, fd] = fromD.split('-');
        const [ty, tm, td] = toD.split('-');
        const fMonth = MONTH_SHORT_NAMES[parseInt(fm, 10) - 1] || fm;
        const tMonth = MONTH_SHORT_NAMES[parseInt(tm, 10) - 1] || tm;
        return `${parseInt(fd, 10)} ${fMonth} ${fy} — ${parseInt(td, 10)} ${tMonth} ${ty}`;
    }
    if (range && range.startsWith('month-')) {
        const parts = range.split('-'); // ['month', '2026', '9']
        const year = parts[1];
        const monthNum = parseInt(parts[2], 10);
        return `${MONTH_NAMES[monthNum - 1]} ${year}`;
    }
    if (range && range.startsWith('year-')) return `Año ${range.replace('year-', '')}`;
    if (range === '3month') return 'Últimos 3 Meses';
    if (range === '12month') return 'Último Año';
    if (range === 'overall') return 'Histórico Total';
    return range;
}

// ----------------------------------------------------
// EVENT LISTENERS & INICIALIZACIÓN
// ----------------------------------------------------
document.addEventListener('DOMContentLoaded', async () => {
    setupEventListeners();
    updateCloudUI('active');

    const authLoadingView = document.getElementById('auth-loading-view');
    const callbackUrl = new URL(window.location.href);
    const spotifyCode = callbackUrl.searchParams.get('code');
    if (spotifyCode && localStorage.getItem('code_verifier')) {
        await fetchAccessToken(spotifyCode);
    }
    const lastFmLoginComplete = callbackUrl.searchParams.get('lastfm_login') === '1';
    const lastFmAuthError = callbackUrl.searchParams.get('lastfm_error');
    callbackUrl.searchParams.delete('lastfm_login');
    callbackUrl.searchParams.delete('lastfm_error');
    if (lastFmLoginComplete || lastFmAuthError) {
        window.history.replaceState({}, '', `${callbackUrl.pathname}${callbackUrl.search}${callbackUrl.hash}`);
    }

    if (lastFmLoginComplete) {
        localStorage.removeItem('spoti_logged_out');
    }

    let verifiedLastFmUser = null;
    let verifiedLastFmOwner = false;
    try {
        const sessionResponse = await fetch('/api/lastfm/session', { cache: 'no-store' });
        if (!sessionResponse.ok) throw new Error(`Last.fm session check returned HTTP ${sessionResponse.status}`);
        const sessionData = await sessionResponse.json();
        if (typeof sessionData.user === 'string' && sessionData.user.trim()) {
            verifiedLastFmUser = sessionData.user.trim();
            verifiedLastFmOwner = sessionData.isOwner === true;
        }
    } catch (error) {
        console.error('No se pudo verificar la sesión de Last.fm:', error);
    }

    const isLoggedOut = localStorage.getItem('spoti_logged_out') === 'true';
    if (verifiedLastFmUser && (!isLoggedOut || lastFmLoginComplete)) {
        isVerifiedLastFmOwner = verifiedLastFmOwner;
        localStorage.setItem('lastfm_user', verifiedLastFmUser);
        localStorage.setItem('lastfm_key', DEFAULT_LASTFM_KEY);
        setCurrentAuthUser({
            username: verifiedLastFmUser,
            lastfmUser: verifiedLastFmUser,
            authProvider: 'lastfm',
            loggedInAt: new Date().toISOString()
        });
    }

    const authAccount = getCurrentAuthUser();
    const hasAuthAccount = !!authAccount;
    const isAuthenticated = !isLoggedOut && hasAuthAccount;
    if (isAuthenticated && (authAccount.isOwner === true || String(authAccount.username || '').toLowerCase() === 'vrak')) {
        isVerifiedLastFmOwner = true;
        localStorage.setItem('lastfm_user', authAccount.lastfmUser || DEFAULT_LASTFM_USER);
        localStorage.setItem('lastfm_key', DEFAULT_LASTFM_KEY);
    }

    if (authLoadingView) authLoadingView.classList.add('d-none');

    if (isAuthenticated) {
        isDemoSession = false;
        sessionStorage.removeItem('tunetracker_demo_session');
        showDashboard();
    } else {
        showLogin();
        if (lastFmAuthError) {
            const errorMessages = {
                authorization: 'No se pudo autorizar la cuenta de Last.fm. Inténtalo de nuevo.',
                configuration: 'Falta configurar LASTFM_SHARED_SECRET en el servidor para activar el inicio de sesión con Last.fm.',
                verification: 'Last.fm no pudo verificar la autorización. Inténtalo de nuevo.'
            };
            const loginError = document.getElementById('login-auth-error');
            if (loginError) {
                loginError.textContent = errorMessages[lastFmAuthError] || 'No se pudo iniciar sesión con Last.fm.';
                loginError.classList.remove('d-none');
            }
        }
    }
});

function setupEventListeners() {
    // Navegación Desktop Tabs
    document.querySelectorAll('.desktop-nav-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const tab = e.currentTarget.getAttribute('data-tab');
            switchAppView(tab);
        });
    });

    setupProfileEditorListeners();

    // Sistema de Login con Contraseña, Registro (sin Last.fm obligatorio) y Botón Last.fm
    const tabAuthLogin = document.getElementById('tab-auth-login');
    const tabAuthRegister = document.getElementById('tab-auth-register');
    const loginAuthForm = document.getElementById('login-auth-form');
    const registerAuthForm = document.getElementById('register-auth-form');
    const loginUsernameInput = document.getElementById('login-username-input');
    const loginPasswordInput = document.getElementById('login-password-input');
    const loginAuthError = document.getElementById('login-auth-error');
    const btnLoginSubmit = document.getElementById('btn-login-submit');

    const registerUsernameInput = document.getElementById('register-username-input');
    const registerPasswordInput = document.getElementById('register-password-input');
    const registerAuthError = document.getElementById('register-auth-error');
    const btnRegisterSubmit = document.getElementById('btn-register-submit');
    const btnLoginWithLastFm = document.getElementById('btn-login-with-lastfm');

    function switchAuthMode(mode) {
        const isRegister = mode === 'register';
        const loginPortal = document.getElementById('login-view');
        if (loginPortal) loginPortal.classList.toggle('is-register-mode', isRegister);
        if (tabAuthLogin) {
            tabAuthLogin.classList.toggle('active', !isRegister);
            tabAuthLogin.setAttribute('aria-selected', String(!isRegister));
        }
        if (tabAuthRegister) {
            tabAuthRegister.classList.toggle('active', isRegister);
            tabAuthRegister.setAttribute('aria-selected', String(isRegister));
        }
        if (loginAuthForm) loginAuthForm.classList.toggle('d-none', isRegister);
        if (registerAuthForm) registerAuthForm.classList.toggle('d-none', !isRegister);
        if (loginAuthError) loginAuthError.classList.add('d-none');
        if (registerAuthError) registerAuthError.classList.add('d-none');

        const focusTarget = isRegister ? registerUsernameInput : loginUsernameInput;
        if (focusTarget) focusTarget.focus();
    }

    if (tabAuthLogin) tabAuthLogin.addEventListener('click', () => switchAuthMode('login'));
    if (tabAuthRegister) tabAuthRegister.addEventListener('click', () => switchAuthMode('register'));
    if (btnLoginWithLastFm) {
        btnLoginWithLastFm.addEventListener('click', () => {
            window.location.assign('/api/lastfm/login');
        });
    }

    document.querySelectorAll('.btn-toggle-password').forEach(btn => {
        btn.addEventListener('click', () => {
            const targetId = btn.getAttribute('data-target');
            const input = targetId ? document.getElementById(targetId) : null;
            if (!input) return;
            const isHidden = input.type === 'password';
            input.type = isHidden ? 'text' : 'password';
            btn.setAttribute('aria-pressed', String(isHidden));
            btn.setAttribute('aria-label', isHidden ? 'Ocultar contraseña' : 'Mostrar contraseña');
            const icon = btn.querySelector('i');
            if (icon) {
                icon.className = isHidden ? 'fa-regular fa-eye-slash' : 'fa-regular fa-eye';
            }
        });
    });

    function showAuthFormError(el, msg, focusEl) {
        if (el) {
            el.textContent = msg;
            el.classList.remove('d-none');
        }
        if (focusEl) focusEl.focus();
    }

    if (loginAuthForm) {
        loginAuthForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (loginAuthError) loginAuthError.classList.add('d-none');

            const rawUsername = (loginUsernameInput?.value || '').trim();
            const password = loginPasswordInput?.value || '';

            if (!rawUsername) {
                showAuthFormError(loginAuthError, 'Por favor ingresa tu nombre de usuario.', loginUsernameInput);
                return;
            }
            if (!password) {
                showAuthFormError(loginAuthError, 'Por favor ingresa tu contraseña.', loginPasswordInput);
                return;
            }

            const usernameKey = rawUsername.toLowerCase();
            if (btnLoginSubmit) {
                btnLoginSubmit.disabled = true;
                btnLoginSubmit.innerHTML = '<span class="spinner-border spinner-border-sm me-1.5"></span> Verificando...';
            }

            try {
                const localAccounts = getLocalAuthAccounts();
                let account = localAccounts[usernameKey] || null;
                if (!account) {
                    account = await fetchAuthAccountFromCloud(usernameKey);
                    if (account) saveLocalAuthAccount(usernameKey, account);
                }

                if (!account || !account.passwordHash || !account.salt) {
                    showAuthFormError(loginAuthError, 'Usuario o contraseña incorrectos. Si aún no tienes cuenta, créala en "Crear cuenta".', loginUsernameInput);
                    return;
                }

                const computedHash = await hashPasswordWithSalt(password, account.salt);
                if (computedHash !== account.passwordHash) {
                    showAuthFormError(loginAuthError, 'Usuario o contraseña incorrectos.', loginPasswordInput);
                    return;
                }

                const accountIsOwner = account.isOwner === true || usernameKey === 'vrak';
                isVerifiedLastFmOwner = accountIsOwner;

                localStorage.removeItem('spoti_logged_out');
                setCurrentAuthUser({
                    username: account.username || rawUsername,
                    lastfmUser: accountIsOwner ? (account.lastfmUser || DEFAULT_LASTFM_USER) : null,
                    isOwner: accountIsOwner,
                    loggedInAt: new Date().toISOString()
                });

                if (accountIsOwner) {
                    localStorage.setItem('lastfm_user', account.lastfmUser || DEFAULT_LASTFM_USER);
                    localStorage.setItem('lastfm_key', DEFAULT_LASTFM_KEY);
                    fetch('/api/auth/owner-session', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ username: rawUsername, password })
                    }).catch(() => {});
                } else {
                    localStorage.removeItem('lastfm_user');
                    localStorage.removeItem('lastfm_key');
                }

                isDemoSession = false;
                sessionStorage.removeItem('tunetracker_demo_session');
                unifiedDb = null;
                applyRoleBasedUI();
                showDashboard();
            } catch (err) {
                showAuthFormError(loginAuthError, 'No se pudo verificar la cuenta. Intenta de nuevo.');
            } finally {
                if (btnLoginSubmit) {
                    btnLoginSubmit.disabled = false;
                    btnLoginSubmit.innerHTML = '<i class="fa-solid fa-right-to-bracket"></i><span>Iniciar sesión</span>';
                }
            }
        });
    }

    if (registerAuthForm) {
        registerAuthForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            if (registerAuthError) registerAuthError.classList.add('d-none');

            const rawUsername = (registerUsernameInput?.value || '').trim();
            const password = registerPasswordInput?.value || '';

            if (rawUsername.length < 3) {
                showAuthFormError(registerAuthError, 'El nombre de usuario debe tener al menos 3 caracteres.', registerUsernameInput);
                return;
            }
            if (!/^[a-zA-Z0-9._-]+$/.test(rawUsername)) {
                showAuthFormError(registerAuthError, 'El usuario solo puede contener letras, números, puntos, guiones o guion bajo.', registerUsernameInput);
                return;
            }
            if (password.length < 6) {
                showAuthFormError(registerAuthError, 'La contraseña debe tener al menos 6 caracteres.', registerPasswordInput);
                return;
            }

            const usernameKey = rawUsername.toLowerCase();
            if (btnRegisterSubmit) {
                btnRegisterSubmit.disabled = true;
                btnRegisterSubmit.innerHTML = '<span class="spinner-border spinner-border-sm me-1.5"></span> Creando cuenta...';
            }

            try {
                const localAccounts = getLocalAuthAccounts();
                const existing = localAccounts[usernameKey] || await fetchAuthAccountFromCloud(usernameKey);
                if (existing) {
                    showAuthFormError(registerAuthError, `El usuario "${rawUsername}" ya existe. Inicia sesión o elige otro nombre.`, registerUsernameInput);
                    return;
                }

                const salt = generateSaltHex(16);
                const passwordHash = await hashPasswordWithSalt(password, salt);
                const nowIso = new Date().toISOString();
                const accountObj = {
                    username: rawUsername,
                    usernameKey,
                    passwordHash,
                    salt,
                    algo: 'pbkdf2-sha256-v1',
                    lastfmUser: null,
                    createdAt: nowIso,
                    updatedAt: nowIso
                };

                saveLocalAuthAccount(usernameKey, accountObj);
                pushAuthAccountToCloud(usernameKey, accountObj);

                localStorage.removeItem('spoti_logged_out');
                setCurrentAuthUser({
                    username: rawUsername,
                    lastfmUser: null,
                    loggedInAt: nowIso
                });

                localStorage.removeItem('lastfm_user');
                localStorage.removeItem('lastfm_key');

                isDemoSession = false;
                sessionStorage.removeItem('tunetracker_demo_session');
                unifiedDb = null;
                applyRoleBasedUI();
                showDashboard();
            } catch (err) {
                showAuthFormError(registerAuthError, 'Ocurrió un error al crear la cuenta. Intenta de nuevo.');
            } finally {
                if (btnRegisterSubmit) {
                    btnRegisterSubmit.disabled = false;
                    btnRegisterSubmit.innerHTML = '<i class="fa-solid fa-user-check"></i><span>Crear cuenta</span>';
                }
            }
        });
    }

    const btnLoginDemo = document.getElementById('btn-login-demo');
    if (btnLoginDemo) {
        btnLoginDemo.addEventListener('click', () => {
            localStorage.removeItem('spoti_logged_out');
            isDemoSession = true;
            sessionStorage.setItem('tunetracker_demo_session', 'true');
            unifiedDb = null;
            showDashboard();
        });
    }

    const btnLoginLastFm = document.getElementById('btn-login-lastfm');
    if (btnLoginLastFm) {
        btnLoginLastFm.addEventListener('click', () => {
            localStorage.removeItem('spoti_logged_out');
            isDemoSession = false;
            sessionStorage.removeItem('tunetracker_demo_session');
        });
    }

    // Last.fm Secondary Navigation Tabs (Temas, Artistas, Álbumes, Scrobbles)
    document.querySelectorAll('#content-type-tabs .lastfm-nav-tab, #content-type-tabs .segmented-tab').forEach(btn => {
        btn.addEventListener('click', (e) => {
            document.querySelectorAll('#content-type-tabs .lastfm-nav-tab, #content-type-tabs .segmented-tab').forEach(b => b.classList.remove('active'));
            const target = e.currentTarget;
            target.classList.add('active');
            currentType = target.getAttribute('data-type');
            loadStats();
        });
    });

    // Toolbar Desplegables
    if (selectDataSource) {
        selectDataSource.addEventListener('change', (e) => {
            switchDataSource(e.target.value);
        });
    }

    if (selectTimePeriod) {
        selectTimePeriod.addEventListener('change', (e) => {
            handleTimePeriodChange(e.target.value);
        });
    }

    if (selectMonth) {
        selectMonth.addEventListener('change', (e) => {
            handleMonthChange(e.target.value);
        });
    }

    if (selectLimit) {
        selectLimit.addEventListener('change', (e) => {
            currentLimit = parseInt(e.target.value, 10);
            loadStats();
        });
    }

    if (btnApplyCustomDates) {
        btnApplyCustomDates.addEventListener('click', applyCustomDateRange);
    }
    if (btnSwapDates) {
        btnSwapDates.addEventListener('click', (e) => {
            e.preventDefault();
            const icon = btnSwapDates.querySelector('i');
            if (icon) {
                icon.style.transform = (icon.style.transform === 'rotate(180deg)') ? 'rotate(0deg)' : 'rotate(180deg)';
                icon.style.transition = 'transform 0.25s ease';
            }
            if (inputDateFrom && inputDateTo) {
                const currentTo = inputDateTo.value;
                if (currentTo) {
                    inputDateFrom.value = currentTo;
                }
                // Al hacerlo, que el seleccionador de la derecha se resetee
                inputDateTo.value = '';
                inputDateTo.focus();
            }
        });
    }
    if (inputDateFrom) {
        inputDateFrom.addEventListener('change', () => {
            if (selectTimePeriod && selectTimePeriod.value === 'custom' && inputDateTo?.value) {
                applyCustomDateRange();
            }
        });
    }
    if (inputDateTo) {
        inputDateTo.addEventListener('change', () => {
            if (selectTimePeriod && selectTimePeriod.value === 'custom' && inputDateTo.value) {
                applyCustomDateRange();
            }
        });
    }

    // Modal: Preservar scroll de la página de fondo sin que se reinicie ni suba arriba
    let savedModalScrollY = 0;
    document.addEventListener('show.bs.modal', () => {
        savedModalScrollY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    });
    document.addEventListener('shown.bs.modal', () => {
        const currentY = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
        if (savedModalScrollY > 0 && currentY === 0) {
            window.scrollTo({ top: savedModalScrollY, behavior: 'instant' });
        }
    });
    document.addEventListener('hidden.bs.modal', () => {
        if (typeof savedModalScrollY === 'number') {
            window.scrollTo({ top: savedModalScrollY, behavior: 'instant' });
        }
        // Limpieza de seguridad contra backdrops huérfanos o pantallas bloqueadas
        setTimeout(() => {
            if (!document.querySelector('.modal.show')) {
                document.querySelectorAll('.modal-backdrop').forEach(el => el.remove());
                document.body.classList.remove('modal-open');
                document.body.style.removeProperty('padding-right');
                document.body.style.removeProperty('overflow');
            }
        }, 120);
    });

    const itemStatsModalEl = document.getElementById('itemStatsModal');
    if (itemStatsModalEl) {
        itemStatsModalEl.addEventListener('hidden.bs.modal', () => {
            itemStatsHistory = [];
            currentOpenStats = null;
        });
    }
    // Bloquear el fondo solo mientras un modal está abierto.
    const preventModalBackgroundTouchmove = (e) => {
        if (document.body.classList.contains('modal-open')) {
            if (!e.target.closest('.modal-body') && !e.target.closest('.modal-dialog')) {
                e.preventDefault();
            }
        }
    };
    document.addEventListener('show.bs.modal', () => {
        document.addEventListener('touchmove', preventModalBackgroundTouchmove, { passive: false });
    }, { once: false });
    document.addEventListener('hidden.bs.modal', () => {
        document.removeEventListener('touchmove', preventModalBackgroundTouchmove);
    }, { once: false });

    // Acciones de Actualización PWA / Forzar Limpieza
    if (menuForceUpdate) {
        menuForceUpdate.addEventListener('click', forceAppUpdate);
    }
    if (btnApplyUpdate) {
        btnApplyUpdate.addEventListener('click', forceAppUpdate);
    }

    // Buscador en tiempo real con soporte para escape
    if (filterSearchInput) {
        filterSearchInput.addEventListener('input', handleFilterSearch);
        filterSearchInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                filterSearchInput.value = '';
                if (typeof filterSearchDebounceTimer !== 'undefined' && filterSearchDebounceTimer) {
                    clearTimeout(filterSearchDebounceTimer);
                }
                filterSearchInput.blur();
                renderCurrentItems(currentLoadedItems);
            }
        });
    }

    // Acciones de Análisis y Estadísticas
    if (menuOpenHabits) {
        menuOpenHabits.addEventListener('click', openHabitsModal);
    }
    if (menuOpenForgotten) {
        menuOpenForgotten.addEventListener('click', openForgottenModal);
    }
    if (menuOpenVersus) {
        menuOpenVersus.addEventListener('click', openVersusModal);
    }
    if (menuOpenRecords) {
        menuOpenRecords.addEventListener('click', openRecordsModal);
    }
    if (menuOpenCurator) {
        menuOpenCurator.addEventListener('click', openPlaylistCurator);
    }
    if (btnOpenCuratorNav) {
        btnOpenCuratorNav.addEventListener('click', openPlaylistCurator);
    }

    const menuOpenTrophies = document.getElementById('menu-open-trophies');
    if (menuOpenTrophies) {
        menuOpenTrophies.addEventListener('click', openTrophiesModal);
    }
    const btnOpenTrophiesNav = document.getElementById('btn-open-trophies-nav');
    if (btnOpenTrophiesNav) {
        btnOpenTrophiesNav.addEventListener('click', openTrophiesModal);
    }
    const btnToggleMilestonePush = document.getElementById('btn-toggle-milestone-push');
    if (btnToggleMilestonePush) {
        btnToggleMilestonePush.addEventListener('click', toggleMilestonePushNotifications);
    }
    const btnEnableMilestonePush = document.getElementById('btn-enable-milestone-push');
    if (btnEnableMilestonePush) {
        btnEnableMilestonePush.addEventListener('click', toggleMilestonePushNotifications);
    }

    const menuOpenProgress = document.getElementById('menu-open-progress');
    if (menuOpenProgress) {
        menuOpenProgress.addEventListener('click', openProfileSection);
    }
    const btnOpenProgressNav = document.getElementById('btn-open-progress-nav');
    if (btnOpenProgressNav) {
        btnOpenProgressNav.addEventListener('click', openProfileSection);
    }

    const menuOpenCapsule = document.getElementById('menu-open-capsule');
    if (menuOpenCapsule) {
        menuOpenCapsule.addEventListener('click', openCapsuleModal);
    }
    const menuOpenTrivia = document.getElementById('menu-open-trivia');
    if (menuOpenTrivia) {
        menuOpenTrivia.addEventListener('click', openTriviaModal);
    }
    const menuOpenIceberg = document.getElementById('menu-open-iceberg');
    if (menuOpenIceberg) {
        menuOpenIceberg.addEventListener('click', openIcebergModal);
    }
    const menuOpenEras = document.getElementById('menu-open-eras');
    if (menuOpenEras) {
        menuOpenEras.addEventListener('click', openErasModal);
    }

    // Acciones del Menú Hamburguesa
    if (menuSavePlaylist) {
        menuSavePlaylist.addEventListener('click', handleSavePlaylist);
    }
    if (menuOpenShare) {
        menuOpenShare.addEventListener('click', prepareShareCard);
    }
    if (menuLastFmConnect) {
        menuLastFmConnect.addEventListener('click', () => {
            window.location.assign('/api/lastfm/login');
        });
    }
    if (menuInstallApp) {
        menuInstallApp.addEventListener('click', triggerInstallFlow);
    }
    if (menuLogout) {
        menuLogout.addEventListener('click', handleLogout);
    }

    // Modal Descargar Tarjeta PNG
    if (btnDownloadCard) {
        btnDownloadCard.addEventListener('click', handleDownloadCard);
    }

    // Instalación PWA botones
    if (btnInstallLogin) {
        btnInstallLogin.addEventListener('click', triggerInstallFlow);
    }
    if (btnInstallFab) {
        btnInstallFab.addEventListener('click', triggerInstallFlow);
    }

    // Base de Datos en la Nube (Supabase - Central)
    if (menuGdriveConnect) {
        menuGdriveConnect.addEventListener('click', openGoogleDriveModal);
    }
    if (curatorBtnCloud) {
        curatorBtnCloud.addEventListener('click', openGoogleDriveModal);
    }
    if (btnGdriveUpload) {
        btnGdriveUpload.addEventListener('click', () => saveToCloudDatabase(false));
    }
    if (btnGdriveDownload) {
        btnGdriveDownload.addEventListener('click', () => loadFromCloudDatabase());
    }
    if (gdriveAutosyncToggle) {
        gdriveAutosyncToggle.addEventListener('change', (e) => {
            cloudAutoSync = e.target.checked;
            localStorage.setItem(CLOUD_AUTOSYNC_KEY, String(cloudAutoSync));
        });
    }
}

// ----------------------------------------------------
// GESTIÓN DE FUENTES DE DATOS: UNIFICADO / SPOTIFY / LAST.FM
// ----------------------------------------------------
let fullDbPromise = null;

function triggerBackgroundFullDbLoad() {
    if (fullDbPromise) return fullDbPromise;
    fullDbPromise = (async () => {
        isUnifiedDbLoading = true;
        try {
            const res = await fetch('/data/unified_history.json');
            if (res.ok) {
                const full = await res.json();
                full._isFastCache = false;
                unifiedDb = full;
                await loadTidalEstimates();
                console.log('Base de datos Unificada completa cargada:', full.summary);

                // Guardar snapshot ultraligero (~40 KB) para que Inicio cargue en 0ms
                try {
                    const fastSnapshot = {
                        summary: full.summary,
                        yearlyTops: {
                            '2026': full.yearlyTops?.['2026'] || {},
                            overall: {
                                plays: full.yearlyTops?.overall?.plays,
                                hours: full.yearlyTops?.overall?.hours,
                                tracks: (full.yearlyTops?.overall?.tracks || []).slice(0, 30),
                                artists: (full.yearlyTops?.overall?.artists || []).slice(0, 30)
                            }
                        }
                    };
                    localStorage.setItem('tunetracker_fast_home_cache', JSON.stringify(fastSnapshot));
                } catch (e) {}
            }
        } catch (e) {
            console.warn('Error al cargar unified_history.json:', e);
        } finally {
            isUnifiedDbLoading = false;
        }
        return unifiedDb;
    })();
    return fullDbPromise;
}

async function loadUnifiedDatabase(requireFull = false) {
    // Si estamos en Modo Demo o el usuario no es el dueño, NUNCA cargar los datos personales del creador
    if (isDemoMode() || !isAppOwner()) {
        if (!unifiedDb || !unifiedDb._isDemoDb) {
            unifiedDb = buildDemoDatabase();
            unifiedDb._isDemoDb = true;
        }
        return unifiedDb;
    }

    if (unifiedDb && !unifiedDb._isFastCache && !unifiedDb._isDemoDb) return unifiedDb;

    if (!requireFull && unifiedDb && unifiedDb._isFastCache) {
        return unifiedDb;
    }

    if (!requireFull) {
        try {
            const rawFast = localStorage.getItem('tunetracker_fast_home_cache');
            if (rawFast) {
                const parsed = JSON.parse(rawFast);
                let mSum26 = 0;
                if (parsed?.yearlyTops?.['2026']?.months) {
                    Object.values(parsed.yearlyTops['2026'].months).forEach(m => mSum26 += (m?.plays || 0));
                }
                // Si la caché fast guardada tenía los meses de 2026 desunificados o tracks con valores inválidos, invalidarla
                const hasInvalid26Tracks = Object.values(parsed?.yearlyTops?.['2026']?.months || {}).some(m => (m?.tracks || []).some(t => (t?.plays || 0) <= 0));
                if (parsed?.yearlyTops?.['2026'] && (mSum26 < 10000 || hasInvalid26Tracks)) {
                    localStorage.removeItem('tunetracker_fast_home_cache');
                } else if (parsed && parsed.summary && parsed.yearlyTops) {
                    parsed._isFastCache = true;
                    unifiedDb = parsed;
                    loadTidalEstimates().catch(() => {});
                    // Cargar la base de datos completa en segundo plano sin congelar la UI
                    setTimeout(() => triggerBackgroundFullDbLoad(), 80);
                    return unifiedDb;
                }
            }
        } catch (e) {}

        // Fallback ultrarrápido para móviles y arranque en frío: fast_home.json (85 KB vs 8.42 MB)
        try {
            const fastRes = await fetch('/data/fast_home.json');
            if (fastRes.ok) {
                const fastData = await fastRes.json();
                if (fastData && fastData.summary && fastData.yearlyTops) {
                    fastData._isFastCache = true;
                    unifiedDb = fastData;
                    try {
                        localStorage.setItem('tunetracker_fast_home_cache', JSON.stringify(fastData));
                    } catch (_) {}
                    loadTidalEstimates().catch(() => {});
                    setTimeout(() => triggerBackgroundFullDbLoad(), 120);
                    return unifiedDb;
                }
            }
        } catch (e) {
            console.warn('Fallback fast_home.json fetch failed:', e);
        }
    }

    return await triggerBackgroundFullDbLoad();
}

async function loadSpotifyDatabase(requireFull = false) {
    return await loadUnifiedDatabase(requireFull);
}

async function getActiveDatabase(requireFull = false) {
    return await loadUnifiedDatabase(requireFull);
}

let lastFmDeltaInFlight = null;

async function fetchLastFmDelta(force = false) {
    if (hasFetchedLastFmDelta && !force) return lastFmRecentDelta;
    if (lastFmDeltaInFlight) {
        if (!force) return lastFmDeltaInFlight;
        try { await lastFmDeltaInFlight; } catch (_) {}
    }
    if (isDemoMode() || !getCurrentAuthUser()) return lastFmRecentDelta;

    const run = (async () => {
        try {
            let maxUTS = 0;
            if (Array.isArray(lastFmRecentDelta) && lastFmRecentDelta.length > 0) {
                lastFmRecentDelta.forEach(t => {
                    const u = parseInt(t.date?.uts || t.uts, 10);
                    if (u > maxUTS) maxUTS = u;
                });
            }

            const baseCutoffUTS = Math.floor(new Date('2026-12-01T11:21:34Z').getTime() / 1000);
            const doFullSync = !hasSyncedFullDeltaThisSession || maxUTS <= 0;
            const cutoffUTS = doFullSync ? baseCutoffUTS : Math.max(baseCutoffUTS, maxUTS - 3600);
            await triggerSpotifySync(force);
            const fromIso = new Date(cutoffUTS * 1000).toISOString();
            const listens = doFullSync
                ? await fetchSupabaseListensSince(fromIso, 10)
                : await fetchSupabaseListens({ fromIso, limit: 1000 });
            const newTracks = listensToLastFmTracks(listens);

            if (doFullSync) {
                const dec1UTS = Math.floor(new Date('2026-12-01T00:00:00Z').getTime() / 1000);
                const minFetchedUTS = newTracks.reduce((min, t) => {
                    const u = parseInt(t?.date?.uts || t?.uts, 10) || 0;
                    return (u > 0 && (min === 0 || u < min)) ? u : min;
                }, 0);
                if (newTracks.length > 0) {
                    const authoritativeFromUTS = minFetchedUTS > 0 ? Math.min(minFetchedUTS, dec1UTS) : dec1UTS;
                    const olderPreserved = (lastFmRecentDelta || []).filter(t => {
                        const u = parseInt(t?.date?.uts || t?.uts, 10) || 0;
                        return u >= baseCutoffUTS && u < authoritativeFromUTS;
                    });
                    lastFmRecentDelta = dedupeScrobbleList([...olderPreserved, ...newTracks], 60);
                    hasSyncedFullDeltaThisSession = true;
                } else {
                    const validExisting = (lastFmRecentDelta || []).filter(t => {
                        const u = parseInt(t?.date?.uts || t?.uts, 10) || 0;
                        return u >= baseCutoffUTS;
                    });
                    lastFmRecentDelta = dedupeScrobbleList(validExisting, 60);
                }
            } else {
                const olderKept = (lastFmRecentDelta || []).filter(t => {
                    const u = parseInt(t?.date?.uts || t?.uts, 10) || 0;
                    return u > 0 && u < cutoffUTS;
                });
                lastFmRecentDelta = dedupeScrobbleList([...olderKept, ...newTracks], 60);
            }
            hasFetchedLastFmDelta = true;
            try {
                localStorage.setItem('tunetracker_delta_cache', JSON.stringify(lastFmRecentDelta));
            } catch (e) {}
        } catch (e) {
            console.warn('Error al consultar delta de Last.fm:', e);
        } finally {
            lastFmDeltaInFlight = null;
        }
        return lastFmRecentDelta;
    })();

    lastFmDeltaInFlight = run;
    return run;
}

async function switchDataSource(source) {
    const normalized = window.TuneTrackerStats?.normalizeSource?.(source) || (source === 'lastfm' ? 'live' : source);
    if (currentSource === normalized) return;
    currentSource = normalized;

    const dsLabel = document.getElementById('data-source-label');
    if (dsLabel) dsLabel.textContent = normalized === 'live' ? 'En Vivo' : 'Unificado';

    if (selectDataSource) {
        selectDataSource.value = normalized;
    }

    document.querySelectorAll('#dropdownDataSource + .dropdown-menu .dropdown-item').forEach(item => {
        const isLiveItem = (item.getAttribute('onclick') || '').includes("'live'");
        const shouldBeActive = (normalized === 'live' && isLiveItem) || (normalized !== 'live' && !isLiveItem);
        item.classList.toggle('active', shouldBeActive);
    });

    if (stripHoursWrapper) stripHoursWrapper.classList.remove('d-none');
    if (customDatePickerContainer) customDatePickerContainer.classList.add('d-none');

    currentRange = 'overall';
    if (typeof updateLastFmDateLabel === 'function') updateLastFmDateLabel('Todo el tiempo');
    if (typeof updateLastFmActivePresets === 'function') updateLastFmActivePresets('overall');
    renderPeriodSelectOptions('overall');
    if (selectMonth) {
        selectMonth.disabled = true;
        selectMonth.innerHTML = '<option value="all" selected>Todo el año</option>';
    }

    updateStatStrip();
    await loadStats();
}

function handleTimePeriodChange(val) {
    if (val === 'curator') {
        openPlaylistCurator();
        if (selectTimePeriod) selectTimePeriod.value = currentRange || 'overall';
        return;
    }

    if (val === 'custom') {
        if (customDatePickerContainer) customDatePickerContainer.classList.remove('d-none');
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Todo el año</option>';
        }
        applyCustomDateRange();
        return;
    }

    if (customDatePickerContainer) customDatePickerContainer.classList.add('d-none');

    if (val === 'this-week' || val === '7day') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Esta semana</option>';
        }
        currentRange = 'this-week';
    } else if (val === 'last-month' || val === '1month') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Mes pasado</option>';
        }
        currentRange = 'last-month';
    } else if (val === 'last-6-months' || val === '6month') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Hace 6 meses</option>';
        }
        currentRange = 'last-6-months';
    } else if (val === 'current-month') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Este mes</option>';
        }
        currentRange = 'current-month';
    } else if (val === '4weeks') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Últimas 4 semanas</option>';
        }
        currentRange = '4weeks';
    } else if (val === 'era-tidal') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Todo el periodo</option>';
        }
        currentRange = 'era-tidal';
    } else if (val === 'era-spotify') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Todo el periodo</option>';
        }
        currentRange = 'era-spotify';
    } else if (val === 'era-live' || val === 'era-lastfm') {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Todo el periodo</option>';
        }
        currentRange = 'era-live';
    } else if (val.startsWith('year-')) {
        const year = val.replace('year-', '');
        updateMonthDropdown(year);
        if (selectMonth) {
            selectMonth.disabled = false;
            selectMonth.value = 'all';
        }
        currentRange = val;
    } else {
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.innerHTML = '<option value="all" selected>Todo el año</option>';
        }
        currentRange = val || 'overall';
    }
    updateStatStrip();
    loadStats();
}

function getRangeTopData(activeDb, fromDateStr, toDateStr) {
    if (!activeDb || !activeDb.yearlyTops) return null;

    const fromYM = (fromDateStr || '2019-05-01').slice(0, 7);
    const toYM = (toDateStr || '2026-12-31').slice(0, 7);

    const trackMap = new Map();
    const artistMap = new Map();
    const albumMap = new Map();
    let totalPlays = 0;

    const startYear = parseInt(fromYM.split('-')[0], 10);
    const endYear = parseInt(toYM.split('-')[0], 10);

    for (let y = startYear; y <= endYear; y++) {
        const yData = activeDb.yearlyTops[String(y)];
        if (!yData || !yData.months) continue;

        for (let m = 1; m <= 12; m++) {
            const ymKey = `${y}-${String(m).padStart(2, '0')}`;
            if (ymKey < fromYM || ymKey > toYM) continue;

            const mData = yData.months[String(m)];
            if (!mData) continue;

            totalPlays += (mData.plays || 0);

            (mData.tracks || []).forEach(t => {
                const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist || '')}`;
                const cur = trackMap.get(k) || {
                    name: t.name,
                    artist: t.artist,
                    album: t.album,
                    plays: 0,
                    uri: t.uri
                };
                cur.plays += t.plays;
                trackMap.set(k, cur);
            });

            (mData.artists || []).forEach(a => {
                const k = normalizeKey(a.name);
                const cur = artistMap.get(k) || {
                    name: a.name,
                    plays: 0
                };
                cur.plays += a.plays;
                artistMap.set(k, cur);
            });

            (mData.albums || []).forEach(al => {
                const k = `${normalizeKey(al.name)}:::${normalizeKey(al.artist || '')}`;
                const cur = albumMap.get(k) || {
                    name: al.name,
                    artist: al.artist,
                    plays: 0
                };
                cur.plays += al.plays;
                albumMap.set(k, cur);
            });
        }
    }

    const sortedTracks = Array.from(trackMap.values()).sort((a, b) => b.plays - a.plays);
    const sortedArtists = Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays);
    const sortedAlbums = Array.from(albumMap.values()).sort((a, b) => b.plays - a.plays);
    const approxHours = (totalPlays * 3.4 / 60).toFixed(1);

    return {
        plays: totalPlays,
        hours: approxHours,
        tracks: sortedTracks,
        artists: sortedArtists,
        albums: sortedAlbums
    };
}

function handleMonthChange(val) {
    if (val === 'all') {
        currentRange = selectTimePeriod?.value || 'overall';
    } else {
        const year = (selectTimePeriod?.value || 'year-2026').replace('year-', '');
        currentRange = `month-${year}-${val}`;
    }
    updateStatStrip();
    loadStats();
}

function updateMonthDropdown(year) {
    if (!selectMonth) return;
    const targetYear = parseInt(year, 10);
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth() + 1; // 1 = Enero, 11 = Noviembre, etc.

    let minMonth = 1;
    let maxMonth = 12;

    if (targetYear === currentYear) {
        // En el año en curso, mostrar todos los meses transcurridos hasta el mes actual (sin meses futuros)
        maxMonth = currentMonth;
    } else if (targetYear > currentYear) {
        maxMonth = 0; // Años futuros no tienen meses disponibles
    } else if (targetYear === 2019) {
        // En 2019 la biblioteca inició en Mayo
        minMonth = 5;
    }

    const availableMonths = [];
    for (let m = minMonth; m <= maxMonth; m++) {
        availableMonths.push(m);
    }

    selectMonth.innerHTML = '<option value="all" selected>Todo el año</option>';
    availableMonths.forEach(m => {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = MONTH_NAMES[m - 1];
        selectMonth.appendChild(opt);
    });
}

function navigateToCatalog(type = 'tracks', targetRange = 'current-month') {
    switchAppView('catalog');
    currentType = type || 'tracks';

    // Sincronizar pestañas secundarias de categorías (Temas, Artistas, Álbumes, Scrobbles)
    document.querySelectorAll('#content-type-tabs .lastfm-nav-tab, #content-type-tabs .segmented-tab').forEach(b => {
        if (b.getAttribute('data-type') === currentType) {
            b.classList.add('active');
        } else {
            b.classList.remove('active');
        }
    });

    if (targetRange === 'current-month') {
        selectLastFmDatePreset('current-month');
    } else if (targetRange) {
        selectLastFmDatePreset(targetRange);
    } else {
        selectLastFmDatePreset('overall');
    }

    // Scroll suave hacia la sección de tops y catálogo
    const catSection = document.getElementById('section-catalog');
    if (catSection) {
        catSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}
window.navigateToCatalog = navigateToCatalog;

let lastFmDateViewportRaf = 0;

function supportsNativePopover(el) {
    return Boolean(el && typeof el.showPopover === 'function' && typeof el.hidePopover === 'function');
}

function positionLastFmDateMenu() {
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    const btn = document.getElementById('lastfm-date-picker-btn');
    if (!menu || menu.classList.contains('d-none')) return;

    const viewportW = window.innerWidth || document.documentElement.clientWidth || 375;
    const viewportH = window.innerHeight || document.documentElement.clientHeight || 667;
    const navbar = document.querySelector('body > nav.navbar');
    const navBottom = navbar ? Math.max(0, navbar.getBoundingClientRect().bottom) : 56;
    const bottomNav = document.getElementById('bottom-nav-bar');
    const bottomNavVisible = bottomNav && !bottomNav.classList.contains('d-none') && window.getComputedStyle(bottomNav).display !== 'none';
    const bottomNavHeight = bottomNavVisible ? bottomNav.getBoundingClientRect().height : 0;
    const backdrop = document.getElementById('lastfm-date-backdrop');
    if (backdrop) {
        backdrop.classList.toggle('d-none', viewportW >= 768 || !supportsNativePopover(menu));
    }

    if (viewportW < 768) {
        const top = Math.max(12, Math.round(navBottom + 8));
        const maxHeight = Math.max(220, Math.round(viewportH - top - bottomNavHeight - 16));
        menu.style.left = '12px';
        menu.style.right = '12px';
        menu.style.width = 'auto';
        menu.style.top = `${top}px`;
        menu.style.bottom = 'auto';
        menu.style.maxHeight = `${maxHeight}px`;
        return;
    }

    if (!btn) return;
    const btnRect = btn.getBoundingClientRect();
    const width = Math.min(320, viewportW - 24);
    let right = Math.max(12, Math.round(viewportW - btnRect.right));
    if (viewportW - right - width < 12) {
        right = Math.max(12, viewportW - width - 12);
    }

    menu.style.left = 'auto';
    menu.style.right = `${right}px`;
    menu.style.width = `${width}px`;

    const spaceBelow = Math.round(viewportH - btnRect.bottom - 18);
    const spaceAbove = Math.round(btnRect.top - navBottom - 16);
    const naturalHeight = menu.scrollHeight || 560;

    if (spaceBelow >= Math.min(naturalHeight, 360) || spaceBelow >= spaceAbove) {
        const top = Math.max(Math.round(navBottom + 8), Math.round(btnRect.bottom + 8));
        const maxHeight = Math.max(220, Math.round(viewportH - top - 16));
        menu.style.top = `${top}px`;
        menu.style.bottom = 'auto';
        menu.style.maxHeight = `${maxHeight}px`;
    } else {
        const bottom = Math.max(16, Math.round(viewportH - btnRect.top + 8));
        const maxHeight = Math.max(220, spaceAbove);
        menu.style.top = 'auto';
        menu.style.bottom = `${bottom}px`;
        menu.style.maxHeight = `${maxHeight}px`;
    }
}

function scheduleLastFmDateMenuReposition() {
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    if (!menu || menu.classList.contains('d-none')) return;
    if (lastFmDateViewportRaf) cancelAnimationFrame(lastFmDateViewportRaf);
    lastFmDateViewportRaf = requestAnimationFrame(() => {
        lastFmDateViewportRaf = 0;
        const btn = document.getElementById('lastfm-date-picker-btn');
        if (btn && (window.innerWidth || 0) >= 768) {
            const rect = btn.getBoundingClientRect();
            if (rect.bottom < 0 || rect.top > window.innerHeight) {
                closeLastFmDateMenu();
                return;
            }
        }
        positionLastFmDateMenu();
    });
}

function toggleLastFmDateMenu() {
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    const btn = document.getElementById('lastfm-date-picker-btn');
    const backdrop = document.getElementById('lastfm-date-backdrop');
    if (!menu) return;
    const isHidden = menu.classList.contains('d-none');
    if (isHidden) {
        menu.classList.remove('d-none');
        btn?.classList.add('is-open');
        btn?.setAttribute('aria-expanded', 'true');
        renderLastFmYearMonthChips();
        if (supportsNativePopover(menu)) {
            if (backdrop && (window.innerWidth || 0) < 768) {
                backdrop.classList.remove('d-none');
            }
            try {
                if (!menu.matches(':popover-open')) menu.showPopover();
            } catch (e) {}
        }
        positionLastFmDateMenu();
    } else {
        closeLastFmDateMenu();
    }
}
window.toggleLastFmDateMenu = toggleLastFmDateMenu;

function closeLastFmDateMenu() {
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    const btn = document.getElementById('lastfm-date-picker-btn');
    const backdrop = document.getElementById('lastfm-date-backdrop');
    if (menu) {
        if (supportsNativePopover(menu)) {
            try {
                if (menu.matches(':popover-open')) menu.hidePopover();
            } catch (e) {}
        }
        menu.classList.add('d-none');
    }
    if (backdrop) backdrop.classList.add('d-none');
    if (btn) {
        btn.classList.remove('is-open');
        btn.setAttribute('aria-expanded', 'false');
    }
}
window.closeLastFmDateMenu = closeLastFmDateMenu;

document.addEventListener('click', (e) => {
    const wrapper = document.querySelector('.lastfm-date-selector-wrapper');
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    if (!wrapper && !menu) return;
    if (wrapper?.contains(e.target) || menu?.contains(e.target)) return;
    closeLastFmDateMenu();
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        const menu = document.getElementById('lastfm-date-dropdown-menu');
        if (menu && !menu.classList.contains('d-none')) {
            closeLastFmDateMenu();
        }
    }
});

window.addEventListener('resize', scheduleLastFmDateMenuReposition, { passive: true });
window.addEventListener('scroll', scheduleLastFmDateMenuReposition, { passive: true });

(function setupLastFmDateScrollContainment() {
    const menu = document.getElementById('lastfm-date-dropdown-menu');
    const backdrop = document.getElementById('lastfm-date-backdrop');
    if (menu) {
        menu.addEventListener('wheel', (e) => {
            const maxScroll = menu.scrollHeight - menu.clientHeight;
            if (maxScroll <= 1) {
                e.preventDefault();
                return;
            }
            const atTop = menu.scrollTop <= 0 && e.deltaY < 0;
            const atBottom = menu.scrollTop >= maxScroll - 1 && e.deltaY > 0;
            if (atTop || atBottom) {
                e.preventDefault();
            }
        }, { passive: false });

        menu.addEventListener('touchmove', (e) => {
            if (menu.scrollHeight <= menu.clientHeight + 1) {
                e.preventDefault();
            }
        }, { passive: false });
    }
    if (backdrop) {
        backdrop.addEventListener('wheel', (e) => e.preventDefault(), { passive: false });
        backdrop.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    }
})();

function selectLastFmDatePreset(periodKey) {
    const now = new Date();
    const curY = now.getFullYear();
    const curM = now.getMonth() + 1;
    const monthNamesEs = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    let displayLabel = 'Todo el tiempo';

    if (periodKey === 'overall') {
        currentRange = 'overall';
        displayLabel = 'Todo el tiempo';
        if (selectTimePeriod) selectTimePeriod.value = 'overall';
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.value = 'all';
        }
    } else if (periodKey === 'current-month') {
        currentRange = `month-${curY}-${curM}`;
        displayLabel = `${monthNamesEs[curM - 1]} ${curY}`;
        if (selectTimePeriod) selectTimePeriod.value = `year-${curY}`;
        updateMonthDropdown(curY);
        if (selectMonth) {
            selectMonth.disabled = false;
            selectMonth.value = String(curM);
        }
    } else if (periodKey === 'this-week') {
        currentRange = 'this-week';
        displayLabel = 'Últimos 7 días';
        if (selectTimePeriod) selectTimePeriod.value = 'this-week';
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.value = 'all';
        }
    } else if (periodKey === 'last-month') {
        currentRange = 'last-month';
        displayLabel = 'Últimos 30 días';
        if (selectTimePeriod) selectTimePeriod.value = 'last-month';
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.value = 'all';
        }
    } else if (periodKey === 'last-6-months') {
        currentRange = 'last-6-months';
        displayLabel = 'Últimos 180 días';
        if (selectTimePeriod) selectTimePeriod.value = 'last-6-months';
        if (selectMonth) {
            selectMonth.disabled = true;
            selectMonth.value = 'all';
        }
    } else if (periodKey === 'current-year') {
        currentRange = `year-${curY}`;
        displayLabel = `Año ${curY}`;
        if (selectTimePeriod) selectTimePeriod.value = `year-${curY}`;
        updateMonthDropdown(curY);
        if (selectMonth) {
            selectMonth.disabled = false;
            selectMonth.value = 'all';
        }
    } else if (periodKey.startsWith('year-')) {
        const y = periodKey.replace('year-', '');
        currentRange = periodKey;
        displayLabel = `Año ${y}`;
        if (selectTimePeriod) selectTimePeriod.value = periodKey;
        updateMonthDropdown(y);
        if (selectMonth) {
            selectMonth.disabled = false;
            selectMonth.value = 'all';
        }
    } else if (periodKey.startsWith('month-')) {
        const parts = periodKey.split('-');
        const y = parts[1];
        const m = parseInt(parts[2], 10);
        currentRange = periodKey;
        displayLabel = `${monthNamesEs[m - 1]} ${y}`;
        if (selectTimePeriod) selectTimePeriod.value = `year-${y}`;
        updateMonthDropdown(y);
        if (selectMonth) {
            selectMonth.disabled = false;
            selectMonth.value = String(m);
        }
    } else if (periodKey === 'era-spotify') {
        currentRange = 'era-spotify';
        displayLabel = 'Era Spotify (2019-2025)';
        if (selectTimePeriod) selectTimePeriod.value = 'era-spotify';
    } else if (periodKey === 'era-tidal') {
        currentRange = 'era-tidal';
        displayLabel = 'Era Tidal (2025-2026)';
        if (selectTimePeriod) selectTimePeriod.value = 'era-tidal';
    } else if (periodKey === 'era-live' || periodKey === 'era-lastfm') {
        currentRange = 'era-live';
        displayLabel = 'Era Streaming (2025-Hoy)';
        if (selectTimePeriod) selectTimePeriod.value = 'era-live';
    } else {
        currentRange = periodKey;
        displayLabel = periodKey;
    }

    updateLastFmDateLabel(displayLabel);
    updateLastFmActivePresets(periodKey);
    closeLastFmDateMenu();

    updateStatStrip();
    loadStats();
}
window.selectLastFmDatePreset = selectLastFmDatePreset;

function updateLastFmDateLabel(label) {
    const lbl = document.getElementById('lastfm-date-btn-label');
    if (lbl) lbl.textContent = label;
}

function updateLastFmActivePresets(periodKey) {
    const resolvedKey = (periodKey === 'current-year') ? `year-${new Date().getFullYear()}` : periodKey;
    document.querySelectorAll('.lastfm-preset-item').forEach(btn => {
        const attr = btn.getAttribute('data-period');
        const isCurrentYearMatch = attr === 'current-year' && resolvedKey === `year-${new Date().getFullYear()}`;
        if (attr === periodKey || attr === resolvedKey || isCurrentYearMatch) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    document.querySelectorAll('.lastfm-pill-chip').forEach(btn => {
        const attr = btn.getAttribute('data-period');
        if (attr === periodKey || attr === resolvedKey) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });
}

function updateQuickFilterPills(periodKey) {
    updateLastFmActivePresets(periodKey);
}
window.updateQuickFilterPills = updateQuickFilterPills;

function renderLastFmYearMonthChips() {
    const yearsContainer = document.getElementById('lastfm-years-chips');
    const monthsContainer = document.getElementById('lastfm-months-chips');
    if (!yearsContainer) return;

    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const years = window.TuneTrackerStats
        ? window.TuneTrackerStats.getAvailableYears(unifiedDb, lastFmRecentDelta, now)
        : Array.from({ length: Math.max(1, curYear - 2019 + 1) }, (_, i) => String(curYear - i));

    const toInput = document.getElementById('input-date-to');
    const todayIso = `${curYear}-${String(curMonth).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (toInput) {
        toInput.max = todayIso;
        if (!toInput.value) toInput.value = todayIso;
    }

    let selectedYear = curYear;
    if (currentRange && currentRange.startsWith('year-')) {
        selectedYear = parseInt(currentRange.replace('year-', ''), 10);
    } else if (currentRange && currentRange.startsWith('month-')) {
        selectedYear = parseInt(currentRange.split('-')[1], 10);
    }

    yearsContainer.innerHTML = years.map(yr => {
        const isYearActive = (currentRange === `year-${yr}`) || (selectedYear === parseInt(yr, 10) && currentRange.startsWith('month-'));
        return `<button type="button" class="lastfm-pill-chip ${isYearActive ? 'active' : ''}" data-period="year-${yr}" onclick="selectLastFmDatePreset('year-${yr}')">${yr}</button>`;
    }).join('');

    if (monthsContainer) {
        const monthNamesShort = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
        let maxM = 12;
        let minM = 1;
        if (selectedYear === curYear) {
            maxM = curMonth;
        } else if (selectedYear === 2019) {
            minM = 5;
        }

        const monthsHtml = [];
        for (let m = minM; m <= maxM; m++) {
            const mKey = `month-${selectedYear}-${m}`;
            const isMonthActive = (currentRange === mKey) || (currentRange === 'current-month' && selectedYear === curYear && m === curMonth);
            monthsHtml.push(`<button type="button" class="lastfm-pill-chip ${isMonthActive ? 'active' : ''}" data-period="${mKey}" onclick="selectLastFmDatePreset('${mKey}')">${monthNamesShort[m - 1]}</button>`);
        }
        monthsContainer.innerHTML = monthsHtml.join('');
    }
}
window.renderLastFmYearMonthChips = renderLastFmYearMonthChips;

function applyCustomDateRange() {
    const fromInput = document.getElementById('input-date-from');
    const toInput = document.getElementById('input-date-to');
    const now = new Date();
    const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const from = fromInput?.value || '2019-05-01';
    const to = toInput?.value || todayIso;

    currentRange = `dates_${from}_to_${to}`;
    updateLastFmDateLabel(`${from} → ${to}`);
    closeLastFmDateMenu();

    updateStatStrip();
    loadStats();
}
window.applyCustomDateRange = applyCustomDateRange;

window.__dailyMonthCache = window.__dailyMonthCache || {};
window.__dailyMonthInFlight = window.__dailyMonthInFlight || {};

function getCachedMonthDailyCounts(year, month) {
    const { user } = getLastFmCredentials();
    const memKey = `${user || 'anon'}_${year}_${month}`;
    if (window.__dailyMonthCache[memKey]) return window.__dailyMonthCache[memKey];
    try {
        const raw = localStorage.getItem(`tunetracker_daily_${memKey}`);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                window.__dailyMonthCache[memKey] = parsed;
                return parsed;
            }
        }
    } catch (e) {}
    return null;
}

async function fetchMonthlyDailyCountsFromLastFm(year, month, periodRange, db) {
    if (isDemoMode() || !getCurrentAuthUser()) return;
    const { user } = getLastFmCredentials();
    const cacheUser = user || getCurrentAuthUser()?.username || SPOTIFY_OWNER_USER_ID;
    const memKey = `${cacheUser}_${year}_${month}`;
    if (window.__dailyMonthInFlight[memKey]) return;
    window.__dailyMonthInFlight[memKey] = true;

    try {
        const daysInMonth = new Date(year, month, 0).getDate();
        const fromIso = new Date(year, month - 1, 1, 0, 0, 0).toISOString();
        const toIso = new Date(year, month - 1, daysInMonth, 23, 59, 59).toISOString();
        const rawListens = await fetchSupabaseListens({ fromIso, toIso, limit: 2000 });
        if (!Array.isArray(rawListens)) return;

        const deduped = dedupeScrobbleList(listensToLastFmTracks(rawListens), 60);
        const counts = {};
        for (let d = 1; d <= daysInMonth; d++) counts[d] = 0;

        deduped.forEach(row => {
            const uts = parseInt(row?.date?.uts, 10);
            if (!uts) return;
            const d = new Date(uts * 1000);
            if (d.getFullYear() === year && (d.getMonth() + 1) === month) {
                const day = d.getDate();
                counts[day] = (counts[day] || 0) + 1;
            }
        });

        const totalFetched = Object.values(counts).reduce((a, b) => a + b, 0);
        if (totalFetched > 0) {
            window.__dailyMonthCache[memKey] = counts;
            try {
                localStorage.setItem(`tunetracker_daily_${memKey}`, JSON.stringify(counts));
            } catch (e) {}
            if (currentRange === periodRange) {
                renderCatalogActivityChart(periodRange, db);
            }
        }
    } catch (e) {
        console.warn('Error al cargar días desde Last.fm:', e);
    } finally {
        delete window.__dailyMonthInFlight[memKey];
    }
}

function renderCatalogActivityChart(periodRange, db) {
    const container = document.getElementById('catalog-activity-chart-container');
    if (!container) return;

    const normalizedSrc = window.TuneTrackerStats?.normalizeSource?.(currentSource) || (currentSource === 'lastfm' ? 'live' : currentSource);
    if (normalizedSrc !== 'live' && (!db || !db.yearlyTops)) {
        container.innerHTML = '';
        return;
    }

    const r = window.TuneTrackerStats?.normalizeRangeKey?.(periodRange) || periodRange;
    const now = new Date();
    let cachedDailyMap = null;
    if (r === 'current-month' || r === 'last-month' || (r && r.startsWith('month-'))) {
        let targetY = now.getFullYear();
        let targetM = now.getMonth() + 1;
        if (r === 'last-month') {
            const lm = getLastMonthInfo();
            targetY = parseInt(lm.prevY, 10);
            targetM = parseInt(lm.prevM, 10);
        } else if (r.startsWith('month-')) {
            const parts = r.split('-');
            targetY = parseInt(parts[1], 10) || targetY;
            targetM = parseInt(parts[2], 10) || targetM;
        }
        cachedDailyMap = getCachedMonthDailyCounts(targetY, targetM);
        const basePlays = normalizedSrc === 'live' ? 0 : (db?.yearlyTops?.[String(targetY)]?.months?.[String(targetM)]?.plays || 0);
        if (!cachedDailyMap && basePlays > 0) {
            fetchMonthlyDailyCountsFromLastFm(targetY, targetM, periodRange, db);
        }
    }

    const built = window.TuneTrackerStats
        ? window.TuneTrackerStats.buildChartSeries({
            db,
            liveTracks: lastFmRecentDelta,
            source: normalizedSrc,
            range: periodRange || 'overall',
            overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
            cachedDailyMap,
            now
        })
        : { title: 'Histórico', totalPlays: 0, dataPoints: [] };

    const periodTitle = built.title;
    const dataPoints = built.dataPoints || [];
    const totalPlays = built.totalPlays || 0;
    const isDayLevel = dataPoints.some(pt => pt.label && pt.label.startsWith('Día '));
    const listMaxHeight = isDayLevel ? '195px' : '280px';
    const maxPlays = Math.max(1, ...dataPoints.map(pt => pt.plays));

    container.classList.remove('d-none');
    container.innerHTML = `
        <div class="lastfm-h-chart ${isDayLevel ? 'is-day-level' : ''}">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <span class="text-secondary fw-semibold text-truncate me-2" style="font-size: 0.72rem;">
                    <i class="fa-solid fa-chart-simple text-danger me-1"></i>${periodTitle}
                </span>
                <span class="badge rounded-pill bg-dark border border-white border-opacity-15 text-white flex-shrink-0" style="font-size: 0.68rem;">
                    <i class="fa-solid fa-headphones text-danger me-1"></i>${formatNumber(totalPlays)}
                </span>
            </div>
            <div class="lastfm-h-bars-list ${isDayLevel ? 'is-days-scroll' : ''}" style="max-height: ${listMaxHeight}; overflow-y: auto; padding-right: 4px;">
                ${dataPoints.map(pt => {
                    const pct = Math.min(100, Math.max(pt.plays > 0 ? 3 : 0, Math.round((pt.plays / maxPlays) * 100)));
                    const clickAttr = pt.filterKey ? `onclick="selectLastFmDatePreset('${pt.filterKey}')" style="cursor: pointer;"` : '';
                    return `
                        <div class="lastfm-h-bar-row" ${clickAttr} title="${pt.fullLabel}: ${formatNumber(pt.plays)} streams">
                            <span class="lastfm-h-bar-label ${pt.isActive ? 'is-active' : ''}">${pt.label}</span>
                            <div class="lastfm-h-bar-track">
                                <div class="lastfm-h-bar-fill ${pt.isActive ? 'is-active' : ''}" style="width: ${pct}%;"></div>
                            </div>
                            <span class="lastfm-h-bar-value">${formatNumber(pt.plays)}</span>
                        </div>
                    `;
                }).join('')}
            </div>
        </div>
    `;

    if (isDayLevel) {
        setTimeout(() => {
            const activeEl = container.querySelector('.lastfm-h-bar-fill.is-active, .lastfm-h-bar-label.is-active');
            if (activeEl) {
                const row = activeEl.closest('.lastfm-h-bar-row');
                if (row) {
                    row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                }
            }
        }, 50);
    }
}
window.renderCatalogActivityChart = renderCatalogActivityChart;

function updateStatStrip() {
    if (!statStrip) return;
    statStrip.classList.remove('d-none');
    statStrip.classList.add('d-flex');

    function setStatValues(plays, hours, artists, albums, periodDesc = '', avgPerDay = null, periodDays = 0) {
        const playsExact = Math.round(plays || 0);
        const hoursFloat = parseFloat(hours || 0);
        const hoursExact = Math.round(hoursFloat);
        const minutesExact = Math.round(hoursFloat * 60);
        const artistsExact = Math.round(artists || 0);
        const albumsExact = Math.round(albums || 0);
        stripHoursValue = hoursExact;
        stripMinutesValue = minutesExact;

        if (stripPlaycount) {
            stripPlaycount.textContent = playsExact.toLocaleString('es-ES');
            stripPlaycount.title = `${playsExact.toLocaleString('es-ES')} scrobblings reales registrados${periodDesc ? ' (' + periodDesc + ')' : ''}`;
        }
        renderStripTimeValue();
        if (stripHoursWrapper) {
            stripHoursWrapper.title = `${minutesExact.toLocaleString('es-ES')} minutos en total (${hoursFloat.toFixed(1)} horas)`;
        }
        if (stripArtists) {
            stripArtists.textContent = artistsExact.toLocaleString('es-ES');
            stripArtists.title = `${artistsExact.toLocaleString('es-ES')} artistas únicos reales${periodDesc ? ' (' + periodDesc + ')' : ''}`;
        }
        if (stripAlbums) {
            stripAlbums.textContent = albumsExact.toLocaleString('es-ES');
            stripAlbums.title = `${albumsExact.toLocaleString('es-ES')} álbumes únicos reales${periodDesc ? ' (' + periodDesc + ')' : ''}`;
        }
        if (stripDailyAvg) {
            const safeDays = Math.max(1, Math.round(periodDays || 1));
            const avgNum = Number.isFinite(Number(avgPerDay)) ? Number(avgPerDay) : (playsExact > 0 ? playsExact / safeDays : 0);
            const formattedAvg = avgNum > 0
                ? avgNum.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
                : '0';
            stripDailyAvg.textContent = formattedAvg;
            const avgTooltip = `Promedio de ${formattedAvg} canciones por día (${playsExact.toLocaleString('es-ES')} reproducciones en ${safeDays.toLocaleString('es-ES')} ${safeDays === 1 ? 'día' : 'días'}${periodDesc ? ' · ' + periodDesc : ''})`;
            stripDailyAvg.title = avgTooltip;
            if (stripDailyAvgWrapper) stripDailyAvgWrapper.title = avgTooltip;
        }
    }

    if (stripHoursWrapper) stripHoursWrapper.classList.remove('d-none');

    const normalizedSrc = window.TuneTrackerStats?.normalizeSource?.(currentSource) || (currentSource === 'lastfm' ? 'live' : currentSource);
    const activeDb = (normalizedSrc === 'live') ? null : (unifiedDb || spotifyDb);

    if (normalizedSrc !== 'live' && !activeDb) {
        const fallbackDays = window.TuneTrackerStats?.computePeriodDays?.({ range: currentRange || 'overall', src: normalizedSrc }) || 2793;
        if (normalizedSrc === 'unified') {
            setStatValues(71700, 3691, 1676, 3847, '', 71700 / fallbackDays, fallbackDays);
        } else {
            setStatValues(63124, 3192, 1654, 3465, '', 63124 / fallbackDays, fallbackDays);
        }
        return;
    }

    if (window.TuneTrackerStats) {
        const stats = window.TuneTrackerStats.computeRangeStats({
            db: activeDb,
            liveTracks: lastFmRecentDelta,
            source: normalizedSrc,
            range: currentRange || 'overall',
            tidalEstimates: typeof tidalEstimates !== 'undefined' ? tidalEstimates : null,
            overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
            isOwner: typeof isAppOwner === 'function' ? isAppOwner() : false
        });

        if (normalizedSrc !== 'live' && (currentRange === 'overall' || !currentRange)) {
            const homeBentoTotal = document.getElementById('home-bento-total-plays');
            if (homeBentoTotal) homeBentoTotal.textContent = Math.round(stats.plays).toLocaleString('es-ES');
        }

        const labelDesc = typeof getRangeLabel === 'function' ? getRangeLabel(currentRange || 'overall').toLowerCase() : '';
        setStatValues(stats.plays, stats.hours, stats.uniqueArtists, stats.uniqueAlbums, labelDesc, stats.avgPerDay, stats.periodDays);
    }
}

async function forceAppUpdate() {
    if (menuForceUpdate) {
        menuForceUpdate.innerHTML = '<span class="spinner-border spinner-border-sm me-2 text-info"></span><span class="text-info">Actualizando...</span>';
    }
    try {
        sessionStorage.setItem('tunetracker_just_updated', '1');
        localStorage.removeItem('tunetracker_fast_home_cache');
        if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            for (let r of regs) {
                await r.unregister();
            }
        }
    } catch (e) {
        console.error('Error al limpiar caché:', e);
    }
    window.location.href = window.location.origin + '/?v=' + Date.now();
}

function handleLogout() {
    isVerifiedLastFmOwner = false;
    fetch('/api/lastfm/session', { method: 'DELETE', keepalive: true }).catch(() => {});
    fetch('/api/auth/owner-session', { method: 'DELETE', keepalive: true }).catch(() => {});

    localStorage.removeItem('spotify_access_token');
    localStorage.removeItem('spotify_refresh_token');
    localStorage.removeItem('spotify_token_expires_at');
    localStorage.removeItem('code_verifier');
    localStorage.removeItem('lastfm_user');
    localStorage.removeItem('lastfm_key');
    localStorage.removeItem('tunetracker_owner_mode');
    localStorage.removeItem(AUTH_SESSION_KEY);
    localStorage.setItem('spoti_logged_out', 'true');
    const lPass = document.getElementById('login-password-input');
    const rPass = document.getElementById('register-password-input');
    if (lPass) lPass.value = '';
    if (rPass) rPass.value = '';
    isDemoSession = false;
    sessionStorage.removeItem('tunetracker_demo_session');
    accessToken = null;
    userProfileData = null;
    unifiedDb = null;
    userCustomProfileCache = { key: null, data: null };
    profileEditModeActive = false;

    if (currentlyPlayingTimer) {
        clearInterval(currentlyPlayingTimer);
        currentlyPlayingTimer = null;
    }

    // Resetear datos visuales del perfil
    if (drawerUserName) drawerUserName.textContent = 'Usuario';
    if (drawerUserFollowers) drawerUserFollowers.textContent = '';
    if (drawerUserImg) drawerUserImg.src = DEFAULT_AVATAR_SVG;
    if (userImg) userImg.src = DEFAULT_AVATAR_SVG;
    const heroAvatar = document.getElementById('profile-hero-avatar');
    if (heroAvatar) heroAvatar.src = DEFAULT_AVATAR_SVG;
    if (drawerLastFmStatus) {
        drawerLastFmStatus.textContent = 'Opcional';
        drawerLastFmStatus.className = 'badge bg-secondary bg-opacity-25';
    }
    if (currentlyPlayingContainer) currentlyPlayingContainer.innerHTML = '';

    showLogin();
}

// ----------------------------------------------------
// MOSTRAR VISTAS
// ----------------------------------------------------
function showLogin() {
    const authLoadingView = document.getElementById('auth-loading-view');
    if (authLoadingView) authLoadingView.classList.add('d-none');

    loginView.classList.remove('d-none');
    dashboardView.classList.add('d-none');
    navActions.classList.add('d-none');
    if (desktopNavTabs) desktopNavTabs.classList.add('d-none');

    const bottomNav = document.getElementById('bottom-nav-bar');
    if (bottomNav) bottomNav.classList.add('d-none');
    document.body.classList.remove('with-bottom-nav');

    if (btnInstallFab) btnInstallFab.classList.add('d-none');

    if (currentlyPlayingTimer) {
        clearInterval(currentlyPlayingTimer);
        currentlyPlayingTimer = null;
    }
}

async function showDashboard() {
    const authLoadingView = document.getElementById('auth-loading-view');
    if (authLoadingView) authLoadingView.classList.add('d-none');

    loginView.classList.add('d-none');
    dashboardView.classList.remove('d-none');
    navActions.classList.remove('d-none');
    if (desktopNavTabs) desktopNavTabs.classList.remove('d-none');

    // Mostrar Bottom Navigation Bar y añadir padding inferior al body
    const bottomNav = document.getElementById('bottom-nav-bar');
    if (bottomNav) bottomNav.classList.remove('d-none');
    document.body.classList.add('with-bottom-nav');

    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (!isStandalone && btnInstallFab) {
        btnInstallFab.classList.remove('d-none');
    } else if (btnInstallFab) {
        btnInstallFab.classList.add('d-none');
    }

    initLastFmState();
    applyRoleBasedUI();
    startCurrentlyPlayingPolling();

    // Sincronizar perfil con auto-refresh de token y fallback a Last.fm
    syncUserProfile();

    // Inicializar selects de la barra de herramientas
    if (selectDataSource) selectDataSource.value = currentSource;
    if (selectLimit) selectLimit.value = String(currentLimit);

    // Iniciar con la vista indicada por la URL actual
    switchAppView(getViewFromPath(window.location.pathname), { replace: true });

    try {
        if (currentSource === 'unified') {
            const db = await loadUnifiedDatabase(false);
            if (db) {
                initEngagement(db);
                updateStatStrip();
                refreshHomeView();
            }
            fetchLastFmDelta().then(() => {
                updateStatStrip();
                refreshHomeView();
            });
        } else if (currentSource === 'spotify') {
            const db = await loadSpotifyDatabase();
            if (db) {
                initEngagement(db);
                updateStatStrip();
                refreshHomeView();
            }
            loadStats();
        } else {
            refreshHomeView();
            loadStats();
        }
    } catch (err) {
        console.error('Error durante la carga inicial de showDashboard:', err);
        refreshHomeView();
        loadStats();
    }
}

// ----------------------------------------------------
// SPOTIFY AUTH (OPCIONAL / PARA GUARDAR PLAYLISTS)
// ----------------------------------------------------
function generateRandomString(length) {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < length; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
}

async function generateCodeChallenge(codeVerifier) {
    const data = new TextEncoder().encode(codeVerifier);
    const digest = await window.crypto.subtle.digest('SHA-256', data);
    return btoa(String.fromCharCode.apply(null, new Uint8Array(digest)))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/, '');
}

async function redirectToSpotifyLogin() {
    const verifier = generateRandomString(128);
    const challenge = await generateCodeChallenge(verifier);
    localStorage.setItem('code_verifier', verifier);

    const scope = 'user-read-private user-read-email user-top-read user-read-currently-playing user-read-recently-played playlist-modify-public playlist-modify-private';
    const params = new URLSearchParams({
        client_id: CLIENT_ID,
        response_type: 'code',
        redirect_uri: REDIRECT_URI,
        scope: scope,
        code_challenge_method: 'S256',
        code_challenge: challenge
    });

    document.location = `https://accounts.spotify.com/authorize?${params.toString()}`;
}
window.redirectToSpotifyLogin = redirectToSpotifyLogin;

function setSpotifyDrawerBadgeUI(connected) {
    const badge = document.getElementById('drawer-spotify-status');
    if (!badge) return;
    if (connected) {
        badge.textContent = 'Conectado';
        badge.className = 'badge bg-success bg-opacity-25 text-success border border-success border-opacity-25';
    } else {
        badge.textContent = 'Conectar';
        badge.className = 'badge bg-secondary bg-opacity-25';
    }
}

let _spotifyStatusFetchInFlight = null;

function updateSpotifyDrawerBadge(explicitConnected = null) {
    const badge = document.getElementById('drawer-spotify-status');
    if (!badge) return;
    if (typeof explicitConnected === 'boolean') {
        setSpotifyDrawerBadgeUI(explicitConnected);
        return;
    }

    const hasLocalRefresh = Boolean(localStorage.getItem('spotify_refresh_token'));
    setSpotifyDrawerBadgeUI(hasLocalRefresh);

    if (isAppOwner() && navigator.onLine && !_spotifyStatusFetchInFlight) {
        _spotifyStatusFetchInFlight = fetch('/api/spotify-status', { cache: 'no-store' })
            .then(res => (res.ok ? res.json() : null))
            .then(data => {
                if (!data || typeof data.connected !== 'boolean') return;
                setSpotifyDrawerBadgeUI(data.connected);
                if (data.connected) {
                    // El backend gestiona la rotación PKCE como única fuente de verdad
                    localStorage.removeItem('spotify_refresh_token');
                }
            })
            .catch(() => {})
            .finally(() => {
                _spotifyStatusFetchInFlight = null;
            });
    }
}

async function fetchAccessToken(code) {
    const verifier = localStorage.getItem('code_verifier');
    const params = new URLSearchParams({
        client_id: CLIENT_ID,
        grant_type: 'authorization_code',
        code: code,
        redirect_uri: REDIRECT_URI,
        code_verifier: verifier
    });

    try {
        const response = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: params
        });
        const data = await response.json();
        if (data.access_token) {
            accessToken = data.access_token;
            localStorage.setItem('spotify_access_token', accessToken);
            const expiresAt = Date.now() + ((data.expires_in || 3600) * 1000);
            localStorage.setItem('spotify_token_expires_at', String(expiresAt));
            if (data.refresh_token) {
                const authAcc = getCurrentAuthUser();
                const ownerLikely = Boolean(
                    isAppOwner() ||
                    authAcc?.isOwner === true ||
                    String(authAcc?.username || '').toLowerCase() === 'vrak' ||
                    String(authAcc?.username || '').toLowerCase() === 'vrak_23'
                );
                const synced = await syncSpotifyRefreshTokenToBackend(data.refresh_token, data.access_token, data.expires_in);
                if (synced && ownerLikely) {
                    localStorage.removeItem('spotify_refresh_token');
                } else {
                    localStorage.setItem('spotify_refresh_token', data.refresh_token);
                }
                await triggerSpotifySync(true);
            }
            localStorage.removeItem('spoti_logged_out');
            window.history.replaceState({}, document.title, window.location.origin + '/');
            updateSpotifyDrawerBadge(true);
            return true;
        } else {
            console.warn('Spotify auth token warning:', data);
            window.history.replaceState({}, document.title, window.location.origin + '/');
            return false;
        }
    } catch (err) {
        console.error('fetchAccessToken exception:', err);
        window.history.replaceState({}, document.title, window.location.origin + '/');
        showDashboard();
    }
}

let isRefreshingToken = false;
let refreshPromise = null;

async function refreshAccessToken(force = false) {
    if (isRefreshingToken && refreshPromise) {
        return refreshPromise;
    }

    isRefreshingToken = true;
    refreshPromise = (async () => {
        try {
            // Para el dueño, el backend es la única fuente de verdad de la rotación PKCE
            if (isAppOwner()) {
                try {
                    const backendRes = await fetch(`/api/spotify-token${force ? '?force=1' : ''}`, { cache: 'no-store' });
                    if (backendRes.ok) {
                        const backendData = await backendRes.json();
                        if (backendData?.ok && backendData.access_token) {
                            accessToken = backendData.access_token;
                            localStorage.setItem('spotify_access_token', accessToken);
                            const expiresMs = backendData.expires_at ? Date.parse(backendData.expires_at) : (Date.now() + 3600000);
                            if (Number.isFinite(expiresMs)) {
                                localStorage.setItem('spotify_token_expires_at', String(expiresMs));
                            }
                            localStorage.removeItem('spotify_refresh_token');
                            updateSpotifyDrawerBadge(true);
                            return accessToken;
                        }
                        if (backendData?.connected === false) {
                            localStorage.removeItem('spotify_access_token');
                            localStorage.removeItem('spotify_refresh_token');
                            localStorage.removeItem('spotify_token_expires_at');
                            accessToken = null;
                            updateSpotifyDrawerBadge(false);
                            return null;
                        }
                    }
                } catch (err) {
                    console.warn('No se pudo obtener token de Spotify desde backend:', err);
                }
            }

            const refreshToken = localStorage.getItem('spotify_refresh_token');
            if (!refreshToken) return null;

            const params = new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: refreshToken,
                client_id: CLIENT_ID
            });

            const response = await fetch('https://accounts.spotify.com/api/token', {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: params
            });

            const data = await response.json();
            if (data.access_token) {
                accessToken = data.access_token;
                localStorage.setItem('spotify_access_token', accessToken);
                const expiresAt = Date.now() + ((data.expires_in || 3600) * 1000);
                localStorage.setItem('spotify_token_expires_at', String(expiresAt));
                if (data.refresh_token) {
                    if (isAppOwner()) {
                        const synced = await syncSpotifyRefreshTokenToBackend(data.refresh_token, data.access_token, data.expires_in);
                        if (synced) localStorage.removeItem('spotify_refresh_token');
                        else localStorage.setItem('spotify_refresh_token', data.refresh_token);
                    } else {
                        localStorage.setItem('spotify_refresh_token', data.refresh_token);
                    }
                }
                updateSpotifyDrawerBadge(true);
                return accessToken;
            } else {
                console.warn('No se pudo refrescar el token de Spotify:', data);
                if (data.error === 'invalid_grant') {
                    localStorage.removeItem('spotify_access_token');
                    localStorage.removeItem('spotify_refresh_token');
                    localStorage.removeItem('spotify_token_expires_at');
                    accessToken = null;
                    updateSpotifyDrawerBadge(false);
                }
                return null;
            }
        } catch (err) {
            console.error('Error al refrescar token de Spotify:', err);
            return null;
        } finally {
            isRefreshingToken = false;
            refreshPromise = null;
        }
    })();

    return refreshPromise;
}

async function getValidAccessToken() {
    if (!accessToken) {
        accessToken = localStorage.getItem('spotify_access_token') || null;
    }
    const expiresAt = parseInt(localStorage.getItem('spotify_token_expires_at') || '0', 10);
    const refreshToken = localStorage.getItem('spotify_refresh_token');
    const needsRefresh = !accessToken || !expiresAt || Date.now() > expiresAt - 90000;

    // Si ya expiró o expira en menos de 90 segundos, refrescar desde backend (dueño) o refresh_token local
    if (needsRefresh && (isAppOwner() || refreshToken)) {
        const refreshedToken = await refreshAccessToken(false);
        if (refreshedToken) return refreshedToken;
    }
    return accessToken;
}

async function spotifyFetch(endpoint, options = {}) {
    let token = await getValidAccessToken();
    if (!token) return null;
    try {
        let res = await fetch(`https://api.spotify.com/v1/${endpoint}`, {
            ...options,
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                ...(options.headers || {})
            }
        });

        if (res.status === 401) {
            const newToken = await refreshAccessToken(true);
            if (newToken) {
                res = await fetch(`https://api.spotify.com/v1/${endpoint}`, {
                    ...options,
                    headers: {
                        'Authorization': `Bearer ${newToken}`,
                        'Content-Type': 'application/json',
                        ...(options.headers || {})
                    }
                });
            } else {
                localStorage.removeItem('spotify_access_token');
                accessToken = null;
                return null;
            }
        }

        if (res.status === 204) return { success: true };
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            console.warn(`spotifyFetch error [${res.status}] ${endpoint}:`, errBody);
            return null;
        }
        return await res.json();
    } catch (err) {
        console.warn(`spotifyFetch exception on ${endpoint}:`, err);
        return null;
    }
}

async function createSpotifyPlaylistWithDetails(payload) {
    let token = await getValidAccessToken();
    if (!token) {
        throw new Error('Tu sesión de Spotify no es válida. Inicia sesión de nuevo.');
    }

    const requestCreate = async (authToken) => fetch('https://api.spotify.com/v1/me/playlists', {
        method: 'POST',
        headers: {
            'Authorization': 'Bearer ' + authToken,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });

    let res = await requestCreate(token);
    if (res.status === 401) {
        const newToken = await refreshAccessToken(true);
        if (newToken) {
            res = await requestCreate(newToken);
        } else {
            localStorage.removeItem('spotify_access_token');
            accessToken = null;
            throw new Error('Tu sesión de Spotify expiró. Inicia sesión nuevamente.');
        }
    }

    if (res.ok) {
        return await res.json();
    }

    let detailMessage = `Spotify devolvió un error (${res.status}).`;
    try {
        const errData = await res.json();
        const spotifyMessage = errData?.error?.message || errData?.message;
        if (spotifyMessage) {
            detailMessage = `Spotify: ${spotifyMessage}`;
        } else if (res.statusText) {
            detailMessage = `Spotify (${res.status}): ${res.statusText}`;
        }
    } catch (e) {
        if (res.statusText) {
            detailMessage = `Spotify (${res.status}): ${res.statusText}`;
        }
    }

    throw new Error(detailMessage);
}

const USER_CUSTOM_PROFILE_PREFIX = 'tunetracker_user_profile_v1_';
const DEMO_CUSTOM_PROFILE_KEY = 'tunetracker_demo_profile_v1';
let userCustomProfileCache = { key: null, data: null };
let profileEditModeActive = false;
let profileStatusTimer = null;

function getActiveProfileKey() {
    if (isDemoMode()) return 'demo';
    const { key } = getCurrentNormalizedUser();
    return key || 'guest';
}

function readLocalUserCustomProfile(profileKey) {
    const utils = window.TuneTrackerProfile;
    const fallback = { displayName: null, avatarDataUrl: null, updatedAt: null };
    try {
        const raw = profileKey === 'demo'
            ? sessionStorage.getItem(DEMO_CUSTOM_PROFILE_KEY)
            : localStorage.getItem(`${USER_CUSTOM_PROFILE_PREFIX}${profileKey}`);
        if (!raw) return fallback;
        const parsed = JSON.parse(raw);
        return utils ? utils.normalizeCustomProfileRecord(parsed) : parsed;
    } catch (e) {
        return fallback;
    }
}

function writeLocalUserCustomProfile(profileKey, record) {
    const utils = window.TuneTrackerProfile;
    const normalized = utils ? utils.normalizeCustomProfileRecord(record) : record;
    userCustomProfileCache = { key: profileKey, data: normalized };
    try {
        const serialized = JSON.stringify(normalized);
        if (profileKey === 'demo') {
            sessionStorage.setItem(DEMO_CUSTOM_PROFILE_KEY, serialized);
        } else {
            localStorage.setItem(`${USER_CUSTOM_PROFILE_PREFIX}${profileKey}`, serialized);
        }
    } catch (e) {
        console.warn('No se pudo guardar el perfil localmente:', e);
    }
    return normalized;
}

function getCurrentUserCustomProfile() {
    const key = getActiveProfileKey();
    if (userCustomProfileCache.key === key && userCustomProfileCache.data) {
        return userCustomProfileCache.data;
    }
    const loaded = readLocalUserCustomProfile(key);
    userCustomProfileCache = { key, data: loaded };
    return loaded;
}

async function pushUserCustomProfileToCloud(profileKey, record) {
    if (!profileKey || profileKey === 'demo' || profileKey === 'guest') return true;
    const docId = `user_profile_${profileKey}`;
    const payload = {
        id: docId,
        user_id: profileKey,
        state: record,
        updated_at: new Date().toISOString()
    };

    let supabaseOk = false;
    try {
        if (typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
            const res = await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile`, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates'
                },
                body: JSON.stringify(payload)
            });
            supabaseOk = Boolean(res && res.ok);
        }
    } catch (e) {
        console.warn('Error guardando perfil en Supabase:', e);
    }

    try {
        if (firestoreDb && !isFirestoreBlocked) {
            await firestoreDb.collection('spotitracker_profile').doc(docId).set(payload, { merge: true });
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }
    return supabaseOk;
}

async function pullUserCustomProfileFromCloud(profileKey) {
    if (!profileKey || profileKey === 'demo' || profileKey === 'guest') {
        return getCurrentUserCustomProfile();
    }
    const docId = `user_profile_${profileKey}`;
    let remote = null;

    try {
        if (typeof SUPABASE_PROJECT_URL !== 'undefined' && typeof SUPABASE_ANON_KEY !== 'undefined') {
            const res = await fetch(`${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile?id=eq.${encodeURIComponent(docId)}&select=state`, {
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
                }
            });
            if (res.ok) {
                const rows = await res.json();
                if (rows?.[0]?.state && typeof rows[0].state === 'object') {
                    remote = rows[0].state;
                }
            }
        }
    } catch (e) {}

    if (!remote) {
        try {
            if (firestoreDb && !isFirestoreBlocked) {
                const docSnap = await firestoreDb.collection('spotitracker_profile').doc(docId).get();
                if (docSnap.exists) {
                    const fbState = docSnap.data()?.state || docSnap.data();
                    if (fbState && typeof fbState === 'object') remote = fbState;
                }
            }
        } catch (e) {
            isFirestoreBlocked = true;
        }
    }

    const local = readLocalUserCustomProfile(profileKey);
    const utils = window.TuneTrackerProfile;
    const merged = (remote && utils) ? utils.mergeProfileRecords(local, remote) : (remote || local);
    writeLocalUserCustomProfile(profileKey, merged);
    applyUserProfileIdentityToUI();
    return merged;
}

function getEffectiveUserIdentity() {
    const customProfile = getCurrentUserCustomProfile();
    const { user: lfmUser } = getLastFmCredentials();
    const authUser = getCurrentAuthUser();

    if (window.TuneTrackerProfile) {
        return window.TuneTrackerProfile.computeProfileIdentity({
            customProfile,
            isDemo: isDemoMode(),
            isOwner: isAppOwner(),
            lastfmUser: lfmUser,
            authUsername: authUser?.username || '',
            defaultAvatar: DEFAULT_AVATAR_SVG
        });
    }

    const fallbackName = isDemoMode()
        ? 'Modo Demo'
        : (isAppOwner() ? 'Rodrigo' : (lfmUser || authUser?.username || 'Usuario'));
    return {
        displayName: customProfile?.displayName || fallbackName,
        greetingName: customProfile?.displayName || (isDemoMode() ? 'Explorador' : fallbackName),
        handle: isDemoMode() ? 'Cuenta de demostración' : (authUser?.username ? `@${authUser.username}` : ''),
        avatarUrl: customProfile?.avatarDataUrl || DEFAULT_AVATAR_SVG,
        hasCustomAvatar: Boolean(customProfile?.avatarDataUrl),
        hasCustomName: Boolean(customProfile?.displayName)
    };
}

function showProfileIdentityStatus(message, isError = false) {
    const statusEl = document.getElementById('profile-identity-status');
    if (!statusEl) return;
    if (profileStatusTimer) {
        clearTimeout(profileStatusTimer);
        profileStatusTimer = null;
    }
    statusEl.textContent = message;
    statusEl.classList.remove('d-none', 'is-error');
    if (isError) statusEl.classList.add('is-error');
    profileStatusTimer = setTimeout(() => {
        statusEl.classList.add('d-none');
    }, 3800);
}

function renderProfileHeroBadges(identity, engagementInfo = lastEngagementInfo) {
    const badgesEl = document.getElementById('profile-hero-badges');
    if (!badgesEl) return;

    const badges = [];
    if (isDemoMode()) {
        badges.push('<span class="badge rounded-pill" style="background: rgba(56,189,248,0.16); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.35);">Modo Demo</span>');
    } else if (isAppOwner()) {
        badges.push('<span class="badge rounded-pill" style="background: rgba(251,191,36,0.16); color: #fde68a; border: 1px solid rgba(251,191,36,0.35);"><i class="fa-solid fa-crown me-1"></i>Admin</span>');
    } else {
        badges.push('<span class="badge rounded-pill" style="background: rgba(255,255,255,0.08); color: #f5f5f7; border: 1px solid rgba(255,255,255,0.16);">Cuenta Tune Tracker</span>');
    }

    const { user: lfmUser, key: lfmKey } = getLastFmCredentials();
    if (!isDemoMode() && lfmUser && lfmKey) {
        badges.push(`<span class="badge rounded-pill" style="background: rgba(239,68,68,0.16); color: #fca5a5; border: 1px solid rgba(239,68,68,0.35);"><i class="fa-brands fa-lastfm me-1"></i>${escapeHtml(lfmUser)}</span>`);
    }

    if (engagementInfo?.level) {
        badges.push(`<span class="badge rounded-pill" style="background: rgba(168,85,247,0.16); color: #e9d5ff; border: 1px solid rgba(168,85,247,0.35);">Nv ${engagementInfo.level.level} · ${escapeHtml(engagementInfo.level.rank.name)}</span>`);
    }

    badgesEl.innerHTML = badges.join('');
}

function updateProfileHeroStats(engagementInfo = lastEngagementInfo, db = null) {
    const levelEl = document.getElementById('profile-stat-level');
    const rankEl = document.getElementById('profile-stat-rank');
    const streakEl = document.getElementById('profile-stat-streak');
    const bestStreakEl = document.getElementById('profile-stat-best-streak');
    const streamsEl = document.getElementById('profile-stat-streams');

    if (engagementInfo?.level) {
        if (levelEl) levelEl.textContent = String(engagementInfo.level.level);
        if (rankEl) rankEl.textContent = engagementInfo.level.rank.name;
    }

    const streak = engagementInfo?.streak || getStreakInfo();
    if (streakEl) streakEl.textContent = String(streak.current || 0);
    if (bestStreakEl) bestStreakEl.textContent = String(streak.best || 0);

    const activeDb = db || unifiedDb || spotifyDb;
    if (streamsEl) {
        if (activeDb && window.TuneTrackerStats) {
            const overall = window.TuneTrackerStats.computeRangeStats({
                db: activeDb,
                liveTracks: lastFmRecentDelta,
                source: 'unified',
                range: 'overall',
                tidalEstimates: typeof tidalEstimates !== 'undefined' ? tidalEstimates : null,
                overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
                isOwner: isAppOwner()
            });
            streamsEl.textContent = formatNumber(Math.round(overall.plays || 0));
        } else {
            const bentoTotal = document.getElementById('home-bento-total-plays')?.textContent?.trim();
            if (bentoTotal && /^\d/.test(bentoTotal)) streamsEl.textContent = bentoTotal;
        }
    }
}

function applyUserProfileIdentityToUI() {
    const identity = getEffectiveUserIdentity();

    if (userImg) {
        userImg.src = identity.avatarUrl;
        userImg.alt = `Foto de perfil de ${identity.displayName}`;
    }
    if (drawerUserImg) {
        drawerUserImg.src = identity.avatarUrl;
        drawerUserImg.alt = `Foto de perfil de ${identity.displayName}`;
    }
    if (drawerUserName) {
        drawerUserName.textContent = identity.displayName;
    }

    const heroAvatar = document.getElementById('profile-hero-avatar');
    const heroName = document.getElementById('profile-hero-name');
    const heroHandle = document.getElementById('profile-hero-handle');
    const btnRemoveAvatar = document.getElementById('btn-profile-avatar-remove');
    const btnResetName = document.getElementById('btn-profile-name-reset');

    if (heroAvatar) {
        heroAvatar.src = identity.avatarUrl;
        heroAvatar.alt = `Foto de perfil de ${identity.displayName}`;
    }
    if (heroName) heroName.textContent = identity.displayName;
    if (heroHandle) {
        heroHandle.textContent = identity.handle || '';
        heroHandle.classList.toggle('d-none', !identity.handle);
    }
    if (btnRemoveAvatar) {
        btnRemoveAvatar.classList.toggle('d-none', !identity.hasCustomAvatar);
        btnRemoveAvatar.classList.toggle('d-inline-flex', identity.hasCustomAvatar);
    }
    if (btnResetName) {
        btnResetName.classList.toggle('d-none', !identity.hasCustomName);
    }

    renderProfileHeroBadges(identity, lastEngagementInfo);
    updateHomeGreetingOnly(identity);
}

function updateHomeGreetingOnly(identity = getEffectiveUserIdentity()) {
    const greetingEl = document.getElementById('home-greeting');
    if (!greetingEl) return;
    const hour = new Date().getHours();
    let greeting = '¡Hola de nuevo!';
    if (hour >= 5 && hour < 12) greeting = 'Buenos días';
    else if (hour >= 12 && hour < 19) greeting = 'Buenas tardes';
    else greeting = 'Buenas noches';
    greetingEl.innerHTML = `${greeting}, <span style="color: var(--brand-primary);">${escapeHtml(identity.greetingName)}</span>`;
}

async function processProfileAvatarFile(file) {
    if (!file || !file.type || !file.type.startsWith('image/')) {
        throw new Error('Selecciona un archivo de imagen válido (PNG, JPG, WebP o GIF).');
    }
    if (file.size > 12 * 1024 * 1024) {
        throw new Error('La imagen es demasiado pesada (máximo 12 MB).');
    }

    const objectUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
            el.src = objectUrl;
        });

        const srcW = img.naturalWidth || img.width;
        const srcH = img.naturalHeight || img.height;
        if (!srcW || !srcH) {
            throw new Error('La imagen no tiene dimensiones válidas.');
        }

        const size = 256;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('El navegador no pudo procesar la imagen.');

        const cropSize = Math.min(srcW, srcH);
        const sx = Math.floor((srcW - cropSize) / 2);
        const sy = Math.floor((srcH - cropSize) / 2);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, size, size);

        let dataUrl = canvas.toDataURL('image/webp', 0.84);
        if (!dataUrl.startsWith('data:image/webp')) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.84);
        }
        if (dataUrl.length > 260000) {
            dataUrl = canvas.toDataURL('image/jpeg', 0.68);
        }

        const sanitized = window.TuneTrackerProfile
            ? window.TuneTrackerProfile.sanitizeAvatarDataUrl(dataUrl)
            : dataUrl;
        if (!sanitized) {
            throw new Error('No se pudo optimizar la imagen seleccionada.');
        }
        return sanitized;
    } finally {
        URL.revokeObjectURL(objectUrl);
    }
}

async function saveProfileCustomizationChanges(partialUpdates, successMessage) {
    const profileKey = getActiveProfileKey();
    const current = getCurrentUserCustomProfile();
    const nextRecord = {
        displayName: Object.prototype.hasOwnProperty.call(partialUpdates, 'displayName')
            ? partialUpdates.displayName
            : current.displayName,
        avatarDataUrl: Object.prototype.hasOwnProperty.call(partialUpdates, 'avatarDataUrl')
            ? partialUpdates.avatarDataUrl
            : current.avatarDataUrl,
        updatedAt: new Date().toISOString()
    };

    const saved = writeLocalUserCustomProfile(profileKey, nextRecord);
    applyUserProfileIdentityToUI();

    const cloudOk = await pushUserCustomProfileToCloud(profileKey, saved);
    if (profileKey === 'demo' || profileKey === 'guest') {
        showProfileIdentityStatus(`${successMessage} (solo en esta sesión).`);
    } else if (cloudOk) {
        showProfileIdentityStatus(successMessage);
    } else {
        showProfileIdentityStatus(`${successMessage} (guardado localmente; se sincronizará al reconectar).`);
    }
}

function setProfileNameEditMode(open) {
    const displayRow = document.getElementById('profile-name-display-row');
    const editForm = document.getElementById('profile-name-edit-form');
    const input = document.getElementById('profile-display-name-input');
    const errorEl = document.getElementById('profile-name-error');
    const editBtn = document.getElementById('btn-profile-edit-name');

    profileEditModeActive = Boolean(open);
    if (displayRow) displayRow.classList.toggle('d-none', profileEditModeActive);
    if (editForm) editForm.classList.toggle('d-none', !profileEditModeActive);

    if (errorEl) {
        errorEl.textContent = '';
        errorEl.classList.add('d-none');
    }
    if (input) {
        input.removeAttribute('aria-invalid');
        if (profileEditModeActive) {
            const identity = getEffectiveUserIdentity();
            input.value = identity.displayName || '';
            input.focus();
            input.select();
        }
    }
    if (!profileEditModeActive && editBtn) {
        editBtn.focus();
    }
}

function setupProfileEditorListeners() {
    const avatarFileInput = document.getElementById('profile-avatar-file-input');
    const btnAvatarEdit = document.getElementById('btn-profile-avatar-edit');
    const btnAvatarTrigger = document.getElementById('btn-profile-avatar-trigger');
    const btnAvatarRemove = document.getElementById('btn-profile-avatar-remove');
    const btnEditName = document.getElementById('btn-profile-edit-name');
    const btnCancelName = document.getElementById('btn-profile-name-cancel');
    const btnResetName = document.getElementById('btn-profile-name-reset');
    const nameForm = document.getElementById('profile-name-edit-form');
    const nameInput = document.getElementById('profile-display-name-input');
    const nameError = document.getElementById('profile-name-error');
    const btnSaveName = document.getElementById('btn-profile-name-save');

    const openFilePicker = () => {
        if (!avatarFileInput) return;
        avatarFileInput.value = '';
        avatarFileInput.click();
    };

    if (btnAvatarEdit) btnAvatarEdit.addEventListener('click', openFilePicker);
    if (btnAvatarTrigger) btnAvatarTrigger.addEventListener('click', openFilePicker);

    if (avatarFileInput) {
        avatarFileInput.addEventListener('change', async (e) => {
            const file = e.target?.files?.[0];
            if (!file) return;
            try {
                showProfileIdentityStatus('Procesando imagen...');
                const avatarDataUrl = await processProfileAvatarFile(file);
                await saveProfileCustomizationChanges({ avatarDataUrl }, 'Foto de perfil actualizada.');
            } catch (err) {
                showProfileIdentityStatus(err?.message || 'No se pudo actualizar la foto de perfil.', true);
            } finally {
                avatarFileInput.value = '';
            }
        });
    }

    if (btnAvatarRemove) {
        btnAvatarRemove.addEventListener('click', async () => {
            await saveProfileCustomizationChanges({ avatarDataUrl: null }, 'Se restableció la foto predeterminada.');
        });
    }

    if (btnEditName) {
        btnEditName.addEventListener('click', () => setProfileNameEditMode(true));
    }
    if (btnCancelName) {
        btnCancelName.addEventListener('click', () => setProfileNameEditMode(false));
    }
    if (btnResetName) {
        btnResetName.addEventListener('click', async () => {
            await saveProfileCustomizationChanges({ displayName: null }, 'Se restableció el nombre predeterminado.');
            setProfileNameEditMode(false);
        });
    }

    if (nameInput) {
        nameInput.addEventListener('input', () => {
            if (nameError) {
                nameError.textContent = '';
                nameError.classList.add('d-none');
            }
            nameInput.removeAttribute('aria-invalid');
        });
        nameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                setProfileNameEditMode(false);
                return;
            }
            if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) {
                e.preventDefault();
            }
        });
    }

    if (nameForm) {
        nameForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const rawValue = nameInput ? nameInput.value : '';
            const result = window.TuneTrackerProfile
                ? window.TuneTrackerProfile.validateProfileDisplayName(rawValue)
                : { valid: rawValue.trim().length >= 2, value: rawValue.trim(), error: 'Ingresa al menos 2 caracteres.' };

            if (!result.valid) {
                if (nameError) {
                    nameError.textContent = result.error;
                    nameError.classList.remove('d-none');
                }
                if (nameInput) {
                    nameInput.setAttribute('aria-invalid', 'true');
                    nameInput.focus();
                }
                return;
            }

            if (btnSaveName) btnSaveName.disabled = true;
            try {
                await saveProfileCustomizationChanges({ displayName: result.value }, 'Nombre de perfil guardado.');
                setProfileNameEditMode(false);
            } finally {
                if (btnSaveName) btnSaveName.disabled = false;
            }
        });
    }
}

async function syncUserProfile() {
    applyUserProfileIdentityToUI();

    if (isDemoMode()) {
        if (drawerUserFollowers) drawerUserFollowers.textContent = 'Datos de ejemplo • Sin cuenta vinculada';
        return;
    }

    const profileKey = getActiveProfileKey();
    pullUserCustomProfileFromCloud(profileKey).catch(() => {});

    const { user, key } = getLastFmCredentials();
    if (user && key) {
        await fetchLastFmGlobalStats({ updateProfileUI: true });
        return;
    }

    const authUser = getCurrentAuthUser();
    if (authUser && authUser.username) {
        if (drawerUserFollowers) drawerUserFollowers.textContent = 'Cuenta Tune Tracker • Sin Last.fm';
        applyUserProfileIdentityToUI();
    }
}

// ----------------------------------------------------
// EN VIVO: DETECCIÓN DE REPRODUCCIÓN ACTUAL
// ----------------------------------------------------
let currentlyPlayingTimer = null;
let _currentlyPlayingInFlight = false;
let lastPlayingTrackKey = null;
let livePlaybackState = window.TuneTrackerLive
    ? window.TuneTrackerLive.createInitialPlaybackState()
    : { activeTrack: null, lastPollAt: 0, lastSeenFinishedUts: null };
let currentLiveNowPlayingTrack = null;
let liveSyncDelayTimer = null;
let lastFmPlayingFailureCount = 0;
let lastFmPlayingCooldownUntil = 0;
let catalogNeedsRefresh = false;

async function recordLiveSpotifyScrobble(trackPayload) {
    if (!isAppOwner()) return null;
    if (!trackPayload || !trackPayload.track_name || !trackPayload.artist_name) return null;
    try {
        const res = await fetch('/api/spotify-scrobble', {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ...trackPayload,
                played_at: trackPayload.played_at || new Date().toISOString()
            })
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data?.inserted === true && data?.row) {
            const added = listensToLastFmTracks([data.row]);
            lastFmRecentDelta = dedupeScrobbleList([...(lastFmRecentDelta || []), ...added], 60);
            try {
                localStorage.setItem('tunetracker_delta_cache', JSON.stringify(lastFmRecentDelta));
            } catch (_) {}
        }
        return data;
    } catch (e) {
        console.warn('No se pudo registrar scrobble en vivo:', e);
        return null;
    }
}

async function fetchCurrentlyPlaying() {
    if (!navigator.onLine) return;
    if (Date.now() < lastFmPlayingCooldownUntil) return;
    if (_currentlyPlayingInFlight) return;

    if (isDemoMode()) {
        if (currentlyPlayingContainer) {
            currentlyPlayingContainer.classList.remove('d-none');
            const demoTrack = 'Starboy';
            const demoArtist = 'The Weeknd';
            const artKey = `track::${normalizeKey(demoTrack)}::${normalizeKey(demoArtist)}`;
            const cover = artCache[artKey] || FALLBACK_ART_SVG;
            currentlyPlayingContainer.innerHTML = `
                <div class="dynamic-island" onclick="showItemStats('track', '${escapeJsStr(demoTrack)}', '${escapeJsStr(demoArtist)}')" title="Reproductor de demostración">
                    <img id="dynamic-island-cover" src="${cover}" class="dynamic-island-art" alt="Cover" onerror="safeImgError(this)">
                    <div class="overflow-hidden text-start" style="max-width: 300px;">
                        <div class="d-flex align-items-center gap-1.5">
                            <span style="font-size: 0.66rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #30d158;">
                                ● EN REPRODUCCIÓN (DEMO)
                            </span>
                        </div>
                        <div class="fw-bold text-truncate text-white" style="font-size: 0.94rem; line-height: 1.25;">${escapeHtml(demoTrack)}</div>
                        <small class="text-secondary text-truncate d-block" style="font-size: 0.78rem;">${escapeHtml(demoArtist)}</small>
                    </div>
                    <div class="island-eq ms-2" title="Vista previa en vivo">
                        <span></span><span></span><span></span><span></span>
                    </div>
                </div>
            `;
            if (!artCache[artKey]) {
                resolveSpotifyArtwork(demoTrack, demoArtist, 'track', 'dynamic-island-cover');
            }
        }
        return;
    }

    const authUser = getCurrentAuthUser();
    if (!authUser) {
        if (currentlyPlayingContainer) {
            currentlyPlayingContainer.innerHTML = '';
            currentlyPlayingContainer.classList.add('d-none');
        }
        return;
    }
    if (currentlyPlayingContainer) {
        currentlyPlayingContainer.classList.remove('d-none');
    }

    _currentlyPlayingInFlight = true;
    try {
        const spRes = await fetch('/api/spotify-now-playing', { cache: 'no-store' });
        if (!spRes.ok) {
            lastFmPlayingFailureCount++;
            const delay = Math.min(30000 * Math.pow(2, Math.min(lastFmPlayingFailureCount - 1, 3)), 300000);
            lastFmPlayingCooldownUntil = Date.now() + delay;
            return;
        }
        lastFmPlayingFailureCount = 0;
        lastFmPlayingCooldownUntil = 0;

        const spData = await spRes.json();
        const isPlaying = Boolean(spData?.isPlaying);
        const nowMs = Number.isFinite(Number(spData?.server_now_ms)) ? Number(spData.server_now_ms) : Date.now();

        const todayK = localDateKey();
        let dayChanged = false;
        if (lastLiveDayKey === null) lastLiveDayKey = todayK;
        else if (lastLiveDayKey !== todayK) { lastLiveDayKey = todayK; dayChanged = true; }

        let evaluation = null;
        if (window.TuneTrackerLive) {
            evaluation = window.TuneTrackerLive.evaluateLivePlaybackPoll(livePlaybackState, spData, nowMs);
            livePlaybackState = evaluation.nextState;
            lastSeenScrobbleUts = livePlaybackState.lastSeenFinishedUts;
        }

        const firstTrack = spData?.track_name ? {
            name: spData.track_name,
            artist: { '#text': spData.artist_name || '', name: spData.artist_name || '' },
            album: { '#text': spData.album_name || '', name: spData.album_name || '' },
            image: spData.image_url ? [{ '#text': spData.image_url, size: 'extralarge' }] : [],
            ...(!isPlaying && spData.source === 'recently-played' && spData?.played_at
                ? { date: { uts: String(Math.floor(new Date(spData.played_at).getTime() / 1000)), '#text': spData.played_at } }
                : {}),
            '@attr': isPlaying ? { nowplaying: 'true' } : undefined
        } : null;

        currentLiveNowPlayingTrack = isPlaying && firstTrack ? firstTrack : null;

        if (evaluation?.scrobbleToRecord) {
            if (liveSyncDelayTimer) {
                clearTimeout(liveSyncDelayTimer);
                liveSyncDelayTimer = null;
            }
            recordLiveSpotifyScrobble(evaluation.scrobbleToRecord).then(() => {
                refreshLiveData();
            });
        } else if (evaluation?.shouldSync || evaluation?.finishedUtsChanged || dayChanged) {
            if (liveSyncDelayTimer) {
                clearTimeout(liveSyncDelayTimer);
                liveSyncDelayTimer = null;
            }
            refreshLiveData();
        } else if (evaluation?.shouldDelayedSync) {
            if (liveSyncDelayTimer) clearTimeout(liveSyncDelayTimer);
            liveSyncDelayTimer = setTimeout(() => {
                liveSyncDelayTimer = null;
                refreshLiveData();
            }, 6000);
        }

        if (firstTrack) {
            const trackName = firstTrack.name || '';
            const artistName = firstTrack.artist ? (firstTrack.artist['#text'] || firstTrack.artist.name) : '';
            const trackKey = `${trackName}:::${artistName}:::${isPlaying ? 'live' : 'recent'}`;

            if (trackKey === lastPlayingTrackKey && currentlyPlayingContainer && currentlyPlayingContainer.innerHTML.trim() !== '') {
                return;
            }
            lastPlayingTrackKey = trackKey;

            const artKey = `track::${normalizeKey(trackName)}::${normalizeKey(artistName)}`;
            const lfCover = extractLastFmImg(firstTrack.image);
            if (lfCover && !artCache[artKey]) {
                artCache[artKey] = lfCover;
                saveArtCache();
            }
            const cover = artCache[artKey] || lfCover || FALLBACK_ART_SVG;

            if (currentlyPlayingContainer) {
                currentlyPlayingContainer.innerHTML = `
                    <div class="dynamic-island" onclick="showItemStats('track', '${escapeJsStr(trackName)}', '${escapeJsStr(artistName)}')" title="Toca para ver las estadísticas e historial de esta canción">
                        <img id="dynamic-island-cover" src="${cover}" class="dynamic-island-art" alt="Cover" onerror="safeImgError(this)">
                        <div class="overflow-hidden text-start" style="max-width: 300px;">
                            <div class="d-flex align-items-center gap-1.5">
                                <span style="font-size: 0.66rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: ${isPlaying ? '#30d158' : '#a1a1aa'};">
                                    ${isPlaying ? '● EN REPRODUCCIÓN' : 'ÚLTIMA ESCUCHA'}
                                </span>
                            </div>
                            <div class="fw-bold text-truncate text-white" style="font-size: 0.94rem; line-height: 1.25;">${escapeHtml(trackName)}</div>
                            <small class="text-secondary text-truncate d-block" style="font-size: 0.78rem;">${escapeHtml(artistName)}</small>
                        </div>
                        ${isPlaying ? `
                            <div class="island-eq ms-2" title="Sonando en vivo">
                                <span></span><span></span><span></span><span></span>
                            </div>
                        ` : `
                            <span class="badge rounded-pill ms-1" style="background: rgba(255,255,255,0.08); color: #a1a1aa; font-size: 0.68rem;">
                                <i class="fa-solid fa-chart-simple me-1 text-info"></i>Stats
                            </span>
                        `}
                    </div>
                `;
                if (!artCache[artKey]) {
                    resolveSpotifyArtwork(trackName, artistName, 'track', 'dynamic-island-cover');
                }
            }
        }
    } catch (e) {
        lastFmPlayingFailureCount++;
        lastFmPlayingCooldownUntil = Date.now() + 30000;
    } finally {
        _currentlyPlayingInFlight = false;
    }
}

// Detecta scrobbles nuevos y refresca home, listados y modales sin recargar la página
let lastSeenScrobbleUts = null;
let liveRefreshRunning = false;
let liveRefreshPending = false;
let lastLiveDayKey = null;
function handleLiveScrobbleCheck(rawTracks) {
    const todayK = localDateKey();
    if (lastLiveDayKey === null) lastLiveDayKey = todayK;
    else if (lastLiveDayKey !== todayK) { lastLiveDayKey = todayK; refreshLiveData(); }
    const list = Array.isArray(rawTracks) ? rawTracks : (rawTracks ? [rawTracks] : []);
    const done = list.find(t => t && t.date && t.date.uts);
    if (!done) return;
    const uts = String(done.date.uts);
    if (lastSeenScrobbleUts === null) { lastSeenScrobbleUts = uts; return; }
    if (uts === lastSeenScrobbleUts) return;
    lastSeenScrobbleUts = uts;
    refreshLiveData();
}

async function refreshLiveData() {
    if (liveRefreshRunning) {
        liveRefreshPending = true;
        return;
    }
    liveRefreshRunning = true;
    try {
        await fetchLastFmDelta(true);
        todayPlaysCache = { day: '', at: 0, plays: [] };
        try { updateStatStrip(); } catch (e) {}
        const db = await getActiveDatabase();
        if (db) { try { checkArtistMilestones(db); } catch (e) {} }
        if (currentActiveView === 'catalog') {
            catalogNeedsRefresh = false;
            await loadStats(true);
        } else {
            catalogNeedsRefresh = true;
            if (currentActiveView === 'home') await refreshHomeView();
            else if (currentActiveView === 'profile') renderProfileSection();
        }
        try { refreshEngagement(); } catch (e) {}
        const modalEl = document.getElementById('itemStatsModal');
        if (modalEl && modalEl.classList.contains('show') && currentOpenStats) {
            await showItemStats(currentOpenStats.type, currentOpenStats.name, currentOpenStats.artist, true);
        }
    } catch (e) {
        console.warn('Error en actualización en vivo:', e);
    } finally {
        liveRefreshRunning = false;
        if (liveRefreshPending) {
            liveRefreshPending = false;
            refreshLiveData();
        }
    }
}
window.refreshLiveData = refreshLiveData;
let _lastBackgroundPollAt = 0;
function startCurrentlyPlayingPolling() {
    if (currentlyPlayingTimer) clearInterval(currentlyPlayingTimer);
    fetchCurrentlyPlaying();
    currentlyPlayingTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
            fetchCurrentlyPlaying();
        } else if (isAppOwner() && Date.now() - _lastBackgroundPollAt >= 25000) {
            _lastBackgroundPollAt = Date.now();
            fetchCurrentlyPlaying();
        }
    }, 10000);

    if (!window.__tuneTrackerPlayingListenersBound) {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') fetchCurrentlyPlaying();
        });

        window.addEventListener('focus', () => {
            if (document.visibilityState === 'visible') fetchCurrentlyPlaying();
        });
        window.__tuneTrackerPlayingListenersBound = true;
    }
}

// ----------------------------------------------------
// MOTOR PRINCIPAL DE DATOS: LAST.FM
// ----------------------------------------------------
function initLastFmState() {
    updateSpotifyDrawerBadge();
    const { user, key } = getLastFmCredentials();

    if (user && key) {
        if (drawerLastFmStatus) {
            drawerLastFmStatus.textContent = `@${user}`;
            drawerLastFmStatus.className = 'badge bg-danger bg-opacity-25 text-danger border border-danger border-opacity-25';
        }
    } else {
        if (drawerLastFmStatus) {
            drawerLastFmStatus.textContent = 'Opcional';
            drawerLastFmStatus.className = 'badge bg-secondary bg-opacity-25';
        }
    }
}

async function fetchLastFmGlobalStats(options = {}) {
    const { updateProfileUI = true } = options;
    const { user } = getLastFmCredentials();
    const authUser = getCurrentAuthUser();
    const displayUser = user || authUser?.username || DEFAULT_LASTFM_USER;

    try {
        const rawListens = await fetchSupabaseListens({ limit: 2000 });
        const dedupedTracks = dedupeScrobbleList(listensToLastFmTracks(rawListens), 60);
        const uniqueArtists = new Set(dedupedTracks.map(r => r.artist?.name || r.artist?.['#text']).filter(Boolean)).size;
        const uniqueAlbums = new Set(dedupedTracks.map(r => r.album?.['#text'] || r.album?.name).filter(Boolean)).size;

        if (statStrip) {
            statStrip.classList.remove('d-none');
            statStrip.classList.add('d-flex');
        }
        if (stripPlaycount) stripPlaycount.textContent = formatNumber(dedupedTracks.length);
        if (stripArtists) stripArtists.textContent = formatNumber(uniqueArtists);
        if (stripAlbums) stripAlbums.textContent = formatNumber(uniqueAlbums);

        if (updateProfileUI) {
            applyUserProfileIdentityToUI();
            if (drawerUserFollowers) drawerUserFollowers.textContent = `${formatNumber(dedupedTracks.length)} reproducciones sincronizadas`;
        }
        renderYearsFilter(2021, 1);
    } catch (e) {
        console.warn(e);
    }
}


function renderSkeletons(count = 10) {
    if (!statsList) return;
    statsList.innerHTML = Array.from({ length: count }).map((_, i) => `
        <div class="skeleton-card">
            <div class="skeleton" style="width: 22px; height: 16px;"></div>
            <div class="skeleton rounded" style="width: 36px; height: 36px; flex-shrink: 0;"></div>
            <div class="overflow-hidden flex-grow-1 d-flex flex-column gap-1.5" style="min-width: 0;">
                <div class="skeleton" style="width: ${60 + (i % 4) * 10}%; height: 13px;"></div>
                <div class="skeleton" style="width: ${40 + (i % 3) * 12}%; height: 10px;"></div>
            </div>
            <div class="skeleton rounded-pill" style="width: 48px; height: 18px; flex-shrink: 0;"></div>
        </div>
    `).join('');
}
window.renderSkeletons = renderSkeletons;

function renderErrorState(container, title, message, retryFnName) {
    if (!container) return;
    container.innerHTML = `
        <div class="text-center py-5 p-4 rounded border border-danger border-opacity-25 my-3" style="background-color: var(--bg-surface); grid-column: 1 / -1;">
            <i class="fa-solid fa-triangle-exclamation text-danger mb-3" style="font-size: 2.2rem;"></i>
            <h5 class="fw-bold text-white mb-2">${title}</h5>
            <p class="text-secondary small mx-auto mb-3" style="max-width: 440px;">${message}</p>
            <button class="btn btn-sm btn-outline-danger px-4 py-2 rounded-pill fw-semibold" onclick="${retryFnName}()">
                <i class="fa-solid fa-arrow-rotate-right me-1.5"></i> Reintentar
            </button>
        </div>
    `;
}
window.renderErrorState = renderErrorState;

// ====================================================
// CÁLCULO UNIFICADO Y EXACTO DE STREAMS REALES
// Sincroniza vistas previas, búsquedas, tops y modal
// ====================================================
function getStaticItemBasePlays(type, name, artist, baseItem = null, periodRange = currentRange) {
    const normN = normalizeKey(name || '');
    const normA = normalizeKey(artist || '');
    if (!normN && !normA) return 0;

    // 1. Obtener item base de los Lookups si no se pasó (búsqueda instantánea O(1))
    let item = baseItem;
    const db = unifiedDb || spotifyDb;
    if (!item && db) {
        if (type === 'track') {
            const k = `${normN}:::${normA}`;
            item = db.tracksLookup?.[k];
        } else if (type === 'artist') {
            item = db.artistsLookup?.[normN] || db.artistsLookup?.[normA];
        } else if (type === 'album') {
            const k = `${normN}:::${normA}`;
            item = db.albumsLookup?.[k];
        }
    }

    // 2. Extraer reproducciones base según periodo
    let basePlays = 0;
    if (item) {
        if (!periodRange || periodRange === 'overall' || periodRange === 'era-spotify') {
            basePlays = item.plays || 0;
        } else if (periodRange === 'this-week' || periodRange === '7day') {
            const { fromD, toD } = getThisWeekDateRange();
            if (item.months) {
                Object.entries(item.months).forEach(([ym, cnt]) => {
                    const mStart = `${ym}-01`;
                    const mEnd = `${ym}-31`;
                    if (mEnd >= fromD && mStart <= toD) {
                        basePlays += cnt;
                    }
                });
            }
        } else if (periodRange === 'last-month' || periodRange === '1month') {
            const lm = getLastMonthInfo();
            basePlays = item.months?.[lm.ym] || 0;
        } else if (periodRange === 'last-6-months' || periodRange === '6month') {
            const { fromD, toD } = getLast6MonthsRange();
            const fromYM = fromD.slice(0, 7);
            const toYM = toD.slice(0, 7);
            if (item.months) {
                Object.entries(item.months).forEach(([ym, cnt]) => {
                    if (ym >= fromYM && ym <= toYM) basePlays += cnt;
                });
            }
        } else if (periodRange.startsWith('year-')) {
            const yr = periodRange.replace('year-', '');
            basePlays = item.years?.[yr] || 0;
        } else if (periodRange.startsWith('month-')) {
            const ym = periodRange.replace('month-', '');
            const [y, m] = ym.split('-');
            const paddedYM = `${y}-${String(m).padStart(2, '0')}`;
            const unpaddedYM = `${y}-${parseInt(m, 10)}`;
            basePlays = item.months?.[paddedYM] || item.months?.[unpaddedYM] || 0;
        } else if (periodRange === 'current-month') {
            const now = new Date();
            const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            basePlays = item.months?.[ym] || 0;
        } else if (periodRange.startsWith('dates_')) {
            const [fromD, toD] = periodRange.replace('dates_', '').split('_to_');
            if (item.months) {
                Object.entries(item.months).forEach(([ym, cnt]) => {
                    const mStart = `${ym}-01`;
                    const mEnd = `${ym}-31`;
                    if (mEnd >= fromD && mStart <= toD) {
                        basePlays += cnt;
                    }
                });
            } else {
                basePlays = item.plays || 0;
            }
        } else {
            basePlays = item.plays || 0;
        }
    }

    // 3. Sumar Tidal / Ajustes manuales
    let tidalContribution = 0;
    if (currentSource === 'unified' && isAppOwner() && tidalEstimates) {
        if (type === 'track') {
            const trackEntry = tidalEstimates.tracks?.[normN + ':::' + normA] || tidalEstimates.tracks?.[normN + ':::'] || Object.entries(tidalEstimates.tracks || {}).find(([k]) => k.startsWith(normN + ':::'))?.[1];
            if (trackEntry) {
                if (!periodRange || periodRange === 'overall') {
                    tidalContribution = trackEntry.plays || 0;
                } else if (periodRange.startsWith('year-')) {
                    tidalContribution = trackEntry.years?.[periodRange.replace('year-', '')] || 0;
                } else if (periodRange.startsWith('month-2025-')) {
                    const ym = periodRange.replace('month-', '');
                    const [cy, cm] = ym.split('-');
                    const paddedYm = `${cy}-${String(cm).padStart(2, '0')}`;
                    tidalContribution = trackEntry.months?.[paddedYm] || 0;
                }
            }
        } else if (type === 'artist') {
            const artKey = Object.keys(tidalEstimates.artists || {}).find(k => normalizeKey(k) === normN || normalizeKey(k).includes(normN) || normN.includes(normalizeKey(k)));
            if (artKey && tidalEstimates.artists[artKey]) {
                const artEntry = tidalEstimates.artists[artKey];
                if (!periodRange || periodRange === 'overall') {
                    tidalContribution = artEntry.plays || 0;
                } else if (periodRange.startsWith('year-')) {
                    tidalContribution = artEntry.years?.[periodRange.replace('year-', '')] || 0;
                }
            }
        }
    }

    return basePlays + tidalContribution;
}
window.getStaticItemBasePlays = getStaticItemBasePlays;

let deltaIndexCache = {
    range: null,
    deltaLength: -1,
    tracks: new Map(),
    artists: new Map(),
    albums: new Map()
};

function getDeltaIndexForRange(periodRange = currentRange) {
    if (!Array.isArray(lastFmRecentDelta) || lastFmRecentDelta.length === 0) {
        return null;
    }
    if (deltaIndexCache.range === periodRange && deltaIndexCache.deltaLength === lastFmRecentDelta.length) {
        return deltaIndexCache;
    }

    const tracks = new Map();
    const artists = new Map();
    const albums = new Map();

    for (let i = 0; i < lastFmRecentDelta.length; i++) {
        const t = lastFmRecentDelta[i];
        if (!isDeltaItemInCurrentRange(t, periodRange)) continue;

        const tName = t._normName !== undefined ? t._normName : normalizeKey(t.name || '');
        const tArtist = t._normArtist !== undefined ? t._normArtist : normalizeKey(t.artist ? (t.artist['#text'] || t.artist.name || '') : '');
        const tAlbum = t._normAlbum !== undefined ? t._normAlbum : normalizeKey(t.album ? (t.album['#text'] || t.album.name || '') : '');

        if (tName) {
            const tk = `${tName}:::${tArtist}`;
            tracks.set(tk, (tracks.get(tk) || 0) + 1);
            if (!tracks.has(tName)) tracks.set(tName, 0);
            tracks.set(tName, tracks.get(tName) + 1);
        }
        if (tArtist) {
            artists.set(tArtist, (artists.get(tArtist) || 0) + 1);
        }
        if (tAlbum) {
            const ak = `${tAlbum}:::${tArtist}`;
            albums.set(ak, (albums.get(ak) || 0) + 1);
            if (!albums.has(tAlbum)) albums.set(tAlbum, 0);
            albums.set(tAlbum, albums.get(tAlbum) + 1);
        }
    }

    deltaIndexCache = {
        range: periodRange,
        deltaLength: lastFmRecentDelta.length,
        tracks,
        artists,
        albums
    };
    return deltaIndexCache;
}

function getRealItemPlays(type, name, artist, baseItem = null, periodRange = currentRange) {
    const staticBase = getStaticItemBasePlays(type, name, artist, baseItem, periodRange);

    const normN = normalizeKey(name || '');
    const normA = normalizeKey(artist || '');
    if (!normN && !normA) return staticBase;

    // 4. Sumar Delta en vivo de Last.fm con índice O(1) de alto rendimiento
    let deltaContribution = 0;
    if (currentSource === 'unified' && Array.isArray(lastFmRecentDelta) && lastFmRecentDelta.length > 0) {
        const dIdx = getDeltaIndexForRange(periodRange);
        if (dIdx) {
            if (type === 'track') {
                const fullKey = `${normN}:::${normA}`;
                if (dIdx.tracks.has(fullKey)) {
                    deltaContribution = dIdx.tracks.get(fullKey);
                } else if (!normA && dIdx.tracks.has(normN)) {
                    deltaContribution = dIdx.tracks.get(normN);
                } else {
                    // Fallback para nombres con feat/variaciones leves de artista
                    for (const [k, count] of dIdx.tracks.entries()) {
                        if (!k.includes(':::')) continue;
                        const [kN, kA] = k.split(':::');
                        if (kN === normN && (!normA || !kA || kA.includes(normA) || normA.includes(kA))) {
                            deltaContribution += count;
                        }
                    }
                }
            } else if (type === 'artist') {
                deltaContribution = dIdx.artists.get(normN) || 0;
            } else if (type === 'album') {
                const fullKey = `${normN}:::${normA}`;
                if (dIdx.albums.has(fullKey)) {
                    deltaContribution = dIdx.albums.get(fullKey);
                } else if (!normA && dIdx.albums.has(normN)) {
                    deltaContribution = dIdx.albums.get(normN);
                }
            }
        }
    }

    return staticBase + deltaContribution;
}
window.getRealItemPlays = getRealItemPlays;

async function loadStats(silent = false) {
    if (silent !== true) {
        if (filterSearchInput) filterSearchInput.value = '';
        if (typeof filterSearchDebounceTimer !== 'undefined' && filterSearchDebounceTimer) {
            clearTimeout(filterSearchDebounceTimer);
        }
        renderSkeletons(currentLimit === 'all' ? 20 : Math.min(parseInt(currentLimit, 10) || 12, 16));
    }
    if (loader) loader.classList.add('d-none');

    // ====================================================
    // ====================================================
    // MOTOR UNIFICADO Y MODO EN VIVO (Spotify + Supabase + Archivo Base)
    // ====================================================
    const normalizedSrc = window.TuneTrackerStats?.normalizeSource?.(currentSource) || (currentSource === 'lastfm' ? 'live' : currentSource);
    const isLiveMode = normalizedSrc === 'live';

    const activeDb = isLiveMode ? null : await getActiveDatabase(true);
    if (!isLiveMode && !activeDb) {
        if (loader) loader.classList.add('d-none');
        renderErrorState(statsList, 'Error al cargar la biblioteca', 'No se pudo leer la base de datos histórica unificada.', 'loadStats');
        return;
    }

    if (!hasFetchedLastFmDelta || (currentType === 'recent' && silent !== true) || isLiveMode) {
        await fetchLastFmDelta(currentType === 'recent' && silent !== true);
    }
    if (loader) loader.classList.add('d-none');

    if (!isLiveMode && currentSource === 'unified') {
        await loadTidalEstimates();
    }

    updateStatStrip();
    updateQuickFilterPills(currentRange);
    renderCatalogActivityChart(currentRange, activeDb);
    if (activeDb) {
        checkArtistMilestones(activeDb);
        initEngagement(activeDb);
    }

    const computed = window.TuneTrackerStats
        ? window.TuneTrackerStats.computeRangeStats({
            db: activeDb,
            liveTracks: lastFmRecentDelta,
            source: normalizedSrc,
            range: currentRange,
            tidalEstimates: typeof tidalEstimates !== 'undefined' ? tidalEstimates : null,
            overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
            isOwner: typeof isAppOwner === 'function' ? isAppOwner() : false
        })
        : null;

    if (currentType === 'tracks') {
        const list = computed?.tracks || [];
        if (list.length === 0) {
            statsList.innerHTML = '<div class="text-center text-secondary py-5">No se encontraron canciones registradas para este periodo.</div>';
            return;
        }
        const tracks = list.slice(0, currentLimit).map(t => ({
            name: t.name,
            artist: { name: t.artist },
            album: { name: t.album || '' },
            playcount: String(t.plays),
            image: t.image_url ? [{ '#text': t.image_url, size: 'extralarge' }] : [],
            uri: t.uri || null
        }));
        currentLoadedItems = tracks;
        renderTracks(tracks);
        return;
    }

    if (currentType === 'artists') {
        const list = computed?.artists || [];
        if (list.length === 0) {
            statsList.innerHTML = '<div class="text-center text-secondary py-5">No se encontraron artistas registrados para este periodo.</div>';
            return;
        }
        const artists = list.slice(0, currentLimit).map(a => ({
            name: a.name,
            playcount: String(a.plays),
            image: a.image_url ? [{ '#text': a.image_url, size: 'extralarge' }] : []
        }));
        currentLoadedItems = artists;
        renderArtists(artists);
        return;
    }

    if (currentType === 'albums') {
        const list = computed?.albums || [];
        if (list.length === 0) {
            statsList.innerHTML = '<div class="text-center text-secondary py-5">No se encontraron álbumes registrados para este periodo.</div>';
            return;
        }
        const albums = list.slice(0, currentLimit).map(al => ({
            name: al.name,
            artist: { name: al.artist },
            playcount: String(al.plays),
            image: al.image_url ? [{ '#text': al.image_url, size: 'extralarge' }] : []
        }));
        currentLoadedItems = albums;
        renderAlbums(albums);
        return;
    }

    if (currentType === 'recent') {
        const liveNow = currentLiveNowPlayingTrack ? [{
            name: currentLiveNowPlayingTrack.name,
            artist: { name: currentLiveNowPlayingTrack.artist?.['#text'] || currentLiveNowPlayingTrack.artist?.name || '' },
            album: { name: currentLiveNowPlayingTrack.album?.['#text'] || currentLiveNowPlayingTrack.album?.name || '' },
            date: { uts: Math.floor(Date.now() / 1000) },
            image: currentLiveNowPlayingTrack.image || [],
            uri: null,
            '@attr': { nowplaying: 'true' }
        }] : [];

        const liveHistory = (isLiveMode ? (computed?.liveInRange || lastFmRecentDelta) : lastFmRecentDelta || []).map(dt => ({
            name: dt.name,
            artist: { name: dt.artist ? (dt.artist['#text'] || dt.artist.name || '') : '' },
            album: { name: dt.album ? (dt.album['#text'] || dt.album.name || '') : '' },
            date: dt.date?.uts ? { uts: parseInt(dt.date.uts, 10) } : { uts: Math.floor(Date.now() / 1000) },
            image: dt.image || [],
            duration_ms: dt.duration_ms || 0,
            uri: null,
            '@attr': dt['@attr']
        }));

        const staticRecent = isLiveMode ? [] : (activeDb?.recent || []).map(r => ({
            name: r.name,
            artist: { name: r.artist },
            album: { name: r.album },
            date: { uts: Math.floor(new Date(r.ts).getTime() / 1000) },
            uri: r.uri
        }));

        const combinedRecent = dedupeScrobbleList([...liveNow, ...liveHistory, ...staticRecent], 60);
        if (combinedRecent.length === 0) {
            statsList.innerHTML = '<div class="text-center text-secondary py-5">No se encontraron reproducciones registradas.</div>';
            return;
        }

        const recent = combinedRecent.slice(0, currentLimit);
        currentLoadedItems = recent;
        renderRecent(recent);
        return;
    }
}

// ----------------------------------------------------
// FILTRO POR AÑOS Y MESES ESPECÍFICOS DE USO DE LAST.FM
// ----------------------------------------------------
let userRegYear = null;
let userRegMonth = null;

function renderYearsFilter(regYear, regMonth) {
    userRegYear = regYear;
    userRegMonth = regMonth;
    if (!yearsFilterContainer || !yearsPillList) return;
    const currentYear = new Date().getFullYear();
    yearsPillList.innerHTML = '';

    const years = [];
    for (let y = currentYear; y >= regYear; y--) {
        years.push(y);
    }

    if (years.length === 0) {
        yearsFilterContainer.classList.add('d-none');
        yearsFilterContainer.classList.remove('d-flex');
        return;
    }

    yearsFilterContainer.classList.remove('d-none');
    yearsFilterContainer.classList.add('d-flex');

    years.forEach(year => {
        const btn = document.createElement('button');
        btn.type = 'button';
        const isYearActive = currentRange.startsWith(`year-${year}`) || currentRange.startsWith(`month-${year}-`);
        btn.className = `pill-btn year-pill-btn ${isYearActive ? 'active' : ''}`;
        btn.setAttribute('data-year', year);
        btn.textContent = year;

        btn.addEventListener('click', () => {
            // Deseleccionar botones de periodos relativos
            document.querySelectorAll('#time-range-tabs .pill-btn').forEach(b => b.classList.remove('active'));
            // Activar este botón de año
            document.querySelectorAll('.year-pill-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');

            // Renderizar los meses para este año
            currentRange = `year-${year}`;
            renderMonthsFilter(year, userRegYear, userRegMonth);
            loadStats();
        });

        yearsPillList.appendChild(btn);
    });
}

function renderMonthsFilter(year, regYear, regMonth) {
    if (!monthsFilterContainer || !monthsPillList) return;
    monthsPillList.innerHTML = '';

    const currentYear = new Date().getFullYear();
    const currentMonth = new Date().getMonth() + 1; // 1-12

    const startMonth = (year === regYear) ? (regMonth || 1) : 1;
    const endMonth = (year === currentYear) ? currentMonth : 12;

    monthsFilterContainer.classList.remove('d-none');
    monthsFilterContainer.classList.add('d-flex');

    // Botón "Todo el año"
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = `pill-btn month-pill-btn ${currentRange === `year-${year}` ? 'active' : ''}`;
    allBtn.textContent = 'Todo el año';
    allBtn.addEventListener('click', () => {
        document.querySelectorAll('.month-pill-btn').forEach(b => b.classList.remove('active'));
        allBtn.classList.add('active');
        currentRange = `year-${year}`;
        loadStats();
    });
    monthsPillList.appendChild(allBtn);

    // Botones de cada mes disponible para ese año
    for (let m = startMonth; m <= endMonth; m++) {
        const mBtn = document.createElement('button');
        mBtn.type = 'button';
        mBtn.className = `pill-btn month-pill-btn ${currentRange === `month-${year}-${m}` ? 'active' : ''}`;
        mBtn.textContent = MONTH_SHORT_NAMES[m - 1];
        mBtn.setAttribute('title', `${MONTH_NAMES[m - 1]} ${year}`);

        mBtn.addEventListener('click', () => {
            document.querySelectorAll('#time-range-tabs .pill-btn').forEach(b => b.classList.remove('active'));
            document.querySelectorAll('.month-pill-btn').forEach(b => b.classList.remove('active'));
            mBtn.classList.add('active');

            currentRange = `month-${year}-${m}`;
            loadStats();
        });

        monthsPillList.appendChild(mBtn);
    }
}

async function loadTimestampRangeStats(user, key, fromUTS, toUTS, emptyLabel) {
    try {
        await triggerSpotifySync();
        const fromIso = new Date(Number(fromUTS) * 1000).toISOString();
        const toIso = new Date(Number(toUTS) * 1000).toISOString();
        const listens = await fetchSupabaseListens({ fromIso, toIso, limit: 2000 });
        loader.classList.add('d-none');

        if (currentType === 'recent') {
            const tracks = dedupeScrobbleList(listensToLastFmTracks(listens.slice(0, currentLimit)), 60);
            if (tracks.length === 0) {
                statsList.innerHTML = `<div class="text-center text-secondary py-5">No se encontraron reproducciones registradas en ${emptyLabel}.</div>`;
                return;
            }
            currentLoadedItems = tracks;
            renderRecent(tracks);
            return;
        }

        const aggregated = computeTopsFromListens(listens, currentType, currentLimit);
        if (aggregated.length === 0) {
            statsList.innerHTML = `<div class="text-center text-secondary py-5">No se encontraron registros para ${emptyLabel}.</div>`;
            return;
        }

        const formatted = aggregated.map(item => ({
            name: item.name,
            artist: currentType === 'artists' ? undefined : { name: item.artist },
            playcount: String(item.playcount),
            image: item.image_url ? [{ '#text': item.image_url, size: 'extralarge' }] : []
        }));

        currentLoadedItems = formatted;
        if (currentType === 'tracks') renderTracks(formatted);
        else if (currentType === 'artists') renderArtists(formatted);
        else if (currentType === 'albums') renderAlbums(formatted);
        return;
    } catch (err) {
        console.error('Error al cargar stats por rango:', err);
        if (loader) loader.classList.add('d-none');
        renderErrorState(statsList, 'Error al consultar registros', `Hubo un problema al consultar datos de ${emptyLabel}.`, 'loadStats');
    }
}

// ----------------------------------------------------
// RESOLUCIÓN DE IMÁGENES (SPOTIFY SIN LOGIN + LAST.FM + FALLBACKS)
// ----------------------------------------------------
const ART_CACHE_VERSION = 'v80_spotify_hd';
const ARTIST_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // Revalidar fotos de artistas cada 24 horas
const artCache = JSON.parse(localStorage.getItem('spoti_art_cache') || '{}');
const artCacheMeta = JSON.parse(localStorage.getItem('spoti_art_cache_meta') || '{}');

// Migración y saneamiento: Si la caché contiene URLs no oficiales o previas (Deezer/iTunes/placeholders), se descartan
(function sanitizeArtCache() {
    try {
        const currentVer = localStorage.getItem('spoti_art_cache_version');
        if (currentVer !== ART_CACHE_VERSION) {
            let removed = 0;
            for (const k of Object.keys(artCache)) {
                const val = artCache[k];
                // Mantener exclusivamente carátulas oficiales de Spotify (i.scdn.co o scdn.co)
                if (typeof val !== 'string' || !val.includes('scdn.co')) {
                    delete artCache[k];
                    removed++;
                }
            }
            localStorage.setItem('spoti_art_cache', JSON.stringify(artCache));
            localStorage.setItem('spoti_art_cache_version', ART_CACHE_VERSION);
            if (removed > 0) {
                console.log(`[TuneTracker] Caché de carátulas actualizada a Spotify HD. ${removed} imágenes obsoletas depuradas.`);
            }
        }
    } catch (e) {}
})();

function saveArtCache() {
    try {
        localStorage.setItem('spoti_art_cache', JSON.stringify(artCache));
        localStorage.setItem('spoti_art_cache_meta', JSON.stringify(artCacheMeta));
    } catch (e) {}
}

function isArtCacheStale(key, type) {
    if (type !== 'artist') return false;
    const ts = artCacheMeta[key];
    return !ts || (Date.now() - ts) > ARTIST_CACHE_TTL_MS;
}

function extractLastFmImg(images) {
    if (!Array.isArray(images) || images.length === 0) return null;
    const rev = [...images].reverse();
    for (const img of rev) {
        const url = img?.['#text'];
        if (url && typeof url === 'string' && url.startsWith('http') && !url.includes('2a96cbd8b46e442fc41c2b86b821562f.png')) {
            return url;
        }
    }
    return null;
}

async function resolveSpotifyArtwork(name, artist, type = 'track', elementId) {
    if (!navigator.onLine) return; // Si no hay conexión a internet, no consultar APIs externas

    const key = `${type}::${normalizeKey(name)}::${normalizeKey(artist || '')}`;

    // Si ya existe en caché y es oficial de Spotify, mostrarla de inmediato; si es artista y expiró el TTL, revalidar en segundo plano
    const hasSpotifyCache = artCache[key] && typeof artCache[key] === 'string' && artCache[key].includes('scdn.co');
    if (hasSpotifyCache) {
        const el = document.getElementById(elementId);
        if (el) el.src = artCache[key];
        if (!isArtCacheStale(key, type)) {
            return artCache[key];
        }
    }

    // 1. PRIORIDAD: Consultar el endpoint serverless unificado /api/artwork (Spotify HD sin login + Last.fm + CDN cache)
    try {
        const apiRes = await fetch(`/api/artwork?type=${encodeURIComponent(type)}&name=${encodeURIComponent(name)}&artist=${encodeURIComponent(artist || '')}`);
        if (apiRes.ok) {
            const apiData = await apiRes.json();
            if (apiData && apiData.url) {
                const changed = artCache[key] !== apiData.url;
                artCache[key] = apiData.url;
                artCacheMeta[key] = Date.now();
                saveArtCache();
                if (changed || !hasSpotifyCache) {
                    const el = document.getElementById(elementId);
                    if (el) el.src = apiData.url;
                }
                return apiData.url;
            }
        }
    } catch (e) {}

    if (hasSpotifyCache) return artCache[key];

    // 2. Fallback iTunes Search API directa en cliente (reemplaza a Last.fm)
    try {
        const entityMap = { artist: 'musicArtist', album: 'album', track: 'song' };
        const entity = entityMap[type] || 'song';
        const term = artist ? `${artist} ${name}` : name;
        const itRes = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=1`);
        if (itRes.ok) {
            const itData = await itRes.json();
            const rawUrl = itData?.results?.[0]?.artworkUrl100 || itData?.results?.[0]?.artworkUrl60;
            if (rawUrl) {
                const hdUrl = rawUrl.replace(/\/\d+x\d+bb\./, '/600x600bb.');
                artCache[key] = hdUrl;
                saveArtCache();
                const el = document.getElementById(elementId);
                if (el) el.src = hdUrl;
                return hdUrl;
            }
        }
    } catch (e) {}
}

function getInitialImage(item, name, artist, type) {
    const key = `${type}::${normalizeKey(name)}::${normalizeKey(artist || '')}`;
    if (artCache[key] && typeof artCache[key] === 'string' && artCache[key].includes('scdn.co')) {
        return artCache[key];
    }
    if (type !== 'artist' && item && item.image) {
        const candidate = extractLastFmImg(item.image);
        if (candidate) {
            return candidate;
        }
    }
    return FALLBACK_ART_SVG;
}

function getImageFromItem(item) {
    if (!item) return FALLBACK_ART_SVG;
    const artistName = item.artist ? (item.artist.name || item.artist['#text'] || item.artist) : '';
    const itemType = currentType === 'artists' ? 'artist' : (currentType === 'albums' ? 'album' : 'track');
    const key = `${itemType}::${normalizeKey(item.name)}::${normalizeKey(artistName)}`;
    if (artCache[key] && typeof artCache[key] === 'string' && artCache[key].includes('scdn.co')) return artCache[key];
    return getInitialImage(item, item.name, artistName, itemType);
}

function renderTracks(tracks) {
    statsList.innerHTML = '';
    if (!tracks || tracks.length === 0) {
        statsList.innerHTML = '<div class="text-center text-muted py-5"><i class="fa-solid fa-music fa-2x mb-3 d-block opacity-50"></i>No se encontraron canciones en este periodo</div>';
        return;
    }
    const maxPlays = Math.max(1, Number(tracks[0]?.playcount) || 1);

    tracks.forEach((track, index) => {
        const item = document.createElement('div');
        item.className = 'lastfm-chartlist-row';
        const artistName = track.artist ? (track.artist.name || track.artist['#text'] || track.artist) : '';
        const playcount = formatNumber(track.playcount);
        const rawPlays = Number(track.playcount) || 0;
        const pct = Math.min(100, Math.max(2, Math.round((rawPlays / maxPlays) * 100)));
        const imgId = `art-track-${index}`;
        const initialImg = getInitialImage(track, track.name, artistName, 'track');
        const spotifySearch = `https://open.spotify.com/search/${encodeURIComponent(track.name + ' ' + artistName)}`;
        const rankClass = index === 0 ? 'top-1' : (index === 1 ? 'top-2' : (index === 2 ? 'top-3' : ''));

        item.innerHTML = `
            <span class="lastfm-chartlist-index ${rankClass}">#${String(index + 1).padStart(2, '0')}</span>
            <img id="${imgId}" src="${initialImg}" class="lastfm-chartlist-image" alt="Cover" onerror="safeImgError(this)">
            <div class="lastfm-chartlist-info">
                <div class="lastfm-chartlist-name" title="${escapeHtml(track.name)}">${escapeHtml(track.name)}</div>
                <div class="lastfm-chartlist-artist" title="${escapeHtml(artistName)}">${escapeHtml(artistName)}</div>
            </div>
            <div class="lastfm-chartlist-bar-meter" title="${pct}% del #1">
                <div class="lastfm-chartlist-bar-fill" style="width: ${pct}%;"></div>
            </div>
            <span class="lastfm-chartlist-count"><i class="fa-solid fa-headphones me-1 text-danger"></i>${playcount}</span>
            <div class="lastfm-chartlist-actions">
                <a href="${spotifySearch}" target="_blank" rel="noopener noreferrer" class="btn-card-action" title="Escuchar en Spotify">
                    <i class="fa-brands fa-spotify" style="color: #1ed760; font-size: 0.85rem;"></i>
                </a>
            </div>
        `;

        item.addEventListener('click', () => {
            showItemStats('track', track.name, artistName);
        });

        const spLink = item.querySelector('.btn-card-action');
        if (spLink) spLink.addEventListener('click', (e) => e.stopPropagation());

        statsList.appendChild(item);

        const key = `track::${normalizeKey(track.name)}::${normalizeKey(artistName)}`;
        if (!artCache[key] || (typeof artCache[key] === 'string' && !artCache[key].includes('scdn.co'))) {
            resolveSpotifyArtwork(track.name, artistName, 'track', imgId);
        }
    });
}

function renderArtists(artists) {
    statsList.innerHTML = '';
    if (!artists || artists.length === 0) {
        statsList.innerHTML = '<div class="text-center text-muted py-5"><i class="fa-solid fa-users fa-2x mb-3 d-block opacity-50"></i>No se encontraron artistas en este periodo</div>';
        return;
    }
    const maxPlays = Math.max(1, Number(artists[0]?.playcount || artists[0]?.plays) || 1);

    artists.forEach((artist, index) => {
        const item = document.createElement('div');
        item.className = 'lastfm-chartlist-row';
        const artistName = artist.name || '';
        const playcount = formatNumber(artist.playcount || artist.plays);
        const rawPlays = Number(artist.playcount || artist.plays) || 0;
        const pct = Math.min(100, Math.max(2, Math.round((rawPlays / maxPlays) * 100)));
        const imgId = `art-artist-${index}`;
        const initialImg = getInitialImage(artist, artistName, '', 'artist');
        const spotifySearch = `https://open.spotify.com/search/${encodeURIComponent(artistName)}`;
        const rankClass = index === 0 ? 'top-1' : (index === 1 ? 'top-2' : (index === 2 ? 'top-3' : ''));

        item.innerHTML = `
            <span class="lastfm-chartlist-index ${rankClass}">#${String(index + 1).padStart(2, '0')}</span>
            <img id="${imgId}" src="${initialImg}" class="lastfm-chartlist-image rounded-circle" alt="Artist" onerror="safeImgError(this)">
            <div class="lastfm-chartlist-info">
                <div class="lastfm-chartlist-name" title="${escapeHtml(artistName)}">${escapeHtml(artistName)}</div>
                <div class="lastfm-chartlist-artist">Artista</div>
            </div>
            <div class="lastfm-chartlist-bar-meter" title="${pct}% del #1">
                <div class="lastfm-chartlist-bar-fill" style="width: ${pct}%;"></div>
            </div>
            <span class="lastfm-chartlist-count"><i class="fa-solid fa-headphones me-1 text-danger"></i>${playcount}</span>
            <div class="lastfm-chartlist-actions">
                <a href="${spotifySearch}" target="_blank" rel="noopener noreferrer" class="btn-card-action" title="Ver en Spotify">
                    <i class="fa-brands fa-spotify" style="color: #1ed760; font-size: 0.85rem;"></i>
                </a>
            </div>
        `;

        item.addEventListener('click', () => {
            showItemStats('artist', artistName, '');
        });

        const spLink = item.querySelector('.btn-card-action');
        if (spLink) spLink.addEventListener('click', (e) => e.stopPropagation());

        statsList.appendChild(item);

        const key = `artist::${normalizeKey(artistName)}::`;
        if (!artCache[key] || (typeof artCache[key] === 'string' && !artCache[key].includes('scdn.co')) || isArtCacheStale(key, 'artist')) {
            resolveSpotifyArtwork(artistName, '', 'artist', imgId);
        }
    });
}

function renderAlbums(albums) {
    statsList.innerHTML = '';
    if (!albums || albums.length === 0) {
        statsList.innerHTML = '<div class="text-center text-muted py-5"><i class="fa-solid fa-compact-disc fa-2x mb-3 d-block opacity-50"></i>No se encontraron álbumes en este periodo</div>';
        return;
    }
    const maxPlays = Math.max(1, Number(albums[0]?.playcount || albums[0]?.plays) || 1);

    albums.forEach((album, index) => {
        const item = document.createElement('div');
        item.className = 'lastfm-chartlist-row';
        const artistName = album.artist ? (album.artist.name || album.artist['#text'] || album.artist) : '';
        const playcount = formatNumber(album.playcount || album.plays);
        const rawPlays = Number(album.playcount || album.plays) || 0;
        const pct = Math.min(100, Math.max(2, Math.round((rawPlays / maxPlays) * 100)));
        const imgId = `art-album-${index}`;
        const initialImg = getInitialImage(album, album.name, artistName, 'album');
        const spotifySearch = `https://open.spotify.com/search/${encodeURIComponent(album.name + ' ' + artistName)}`;
        const rankClass = index === 0 ? 'top-1' : (index === 1 ? 'top-2' : (index === 2 ? 'top-3' : ''));

        item.innerHTML = `
            <span class="lastfm-chartlist-index ${rankClass}">#${String(index + 1).padStart(2, '0')}</span>
            <img id="${imgId}" src="${initialImg}" class="lastfm-chartlist-image" alt="Album" onerror="safeImgError(this)">
            <div class="lastfm-chartlist-info">
                <div class="lastfm-chartlist-name" title="${escapeHtml(album.name)}">${escapeHtml(album.name)}</div>
                <div class="lastfm-chartlist-artist" title="${escapeHtml(artistName)}">${escapeHtml(artistName)}</div>
            </div>
            <div class="lastfm-chartlist-bar-meter" title="${pct}% del #1">
                <div class="lastfm-chartlist-bar-fill" style="width: ${pct}%;"></div>
            </div>
            <span class="lastfm-chartlist-count"><i class="fa-solid fa-headphones me-1 text-danger"></i>${playcount}</span>
            <div class="lastfm-chartlist-actions">
                <a href="${spotifySearch}" target="_blank" rel="noopener noreferrer" class="btn-card-action" title="Escuchar en Spotify">
                    <i class="fa-brands fa-spotify" style="color: #1ed760; font-size: 0.85rem;"></i>
                </a>
            </div>
        `;

        item.addEventListener('click', () => {
            showItemStats('album', album.name, artistName);
        });

        const spLink = item.querySelector('.btn-card-action');
        if (spLink) spLink.addEventListener('click', (e) => e.stopPropagation());

        statsList.appendChild(item);

        const key = `album::${normalizeKey(album.name)}::${normalizeKey(artistName)}`;
        if (!artCache[key] || (typeof artCache[key] === 'string' && !artCache[key].includes('scdn.co'))) {
            resolveSpotifyArtwork(album.name, artistName, 'album', imgId);
        }
    });
}

function renderRecent(tracks) {
    statsList.innerHTML = '';
    if (!tracks || tracks.length === 0) {
        statsList.innerHTML = '<div class="text-center text-muted py-5"><i class="fa-solid fa-clock-rotate-left fa-2x mb-3 d-block opacity-50"></i>No hay scrobbles recientes</div>';
        return;
    }
    // Salvaguarda: garantizar orden cronológico inverso estricto (más reciente primero arriba de todo)
    const sortedTracks = [...tracks].sort((a, b) => {
        const aNow = a['@attr']?.nowplaying === 'true';
        const bNow = b['@attr']?.nowplaying === 'true';
        if (aNow && !bNow) return -1;
        if (!aNow && bNow) return 1;
        const utsb = parseInt(b.date?.uts || b.uts, 10) || 0;
        const utsa = parseInt(a.date?.uts || a.uts, 10) || 0;
        return utsb - utsa;
    });

    sortedTracks.forEach((track, index) => {
        const item = document.createElement('div');
        item.className = 'lastfm-chartlist-row';
        const artistName = track.artist ? (track.artist['#text'] || track.artist.name || track.artist) : '';
        const isNowPlaying = track['@attr']?.nowplaying === 'true';
        const playedAtStr = isNowPlaying ? 'En vivo' : formatDate(track.date?.uts);
        const dateObj = track.date?.uts ? new Date(parseInt(track.date.uts, 10) * 1000) : null;
        const fullDateTitle = dateObj ? dateObj.toLocaleString('es-ES', { dateStyle: 'full', timeStyle: 'medium' }) : '';
        const imgId = `art-recent-${index}`;
        const initialImg = getInitialImage(track, track.name, artistName, 'track');
        const spotifySearch = `https://open.spotify.com/search/${encodeURIComponent(track.name + ' ' + artistName)}`;

        item.innerHTML = `
            <span class="lastfm-chartlist-index"><i class="fa-solid ${isNowPlaying ? 'fa-volume-high text-danger' : 'fa-play text-muted'}" style="font-size: 0.72rem;"></i></span>
            <img id="${imgId}" src="${initialImg}" class="lastfm-chartlist-image" alt="Cover" onerror="safeImgError(this)">
            <div class="lastfm-chartlist-info">
                <div class="lastfm-chartlist-name" title="${escapeHtml(track.name)}">${escapeHtml(track.name)}</div>
                <div class="lastfm-chartlist-artist" title="${escapeHtml(artistName)}">${escapeHtml(artistName)}</div>
            </div>
            ${isNowPlaying ? `
                <span class="badge bg-danger bg-opacity-25 text-white border border-danger border-opacity-30 rounded-pill px-2.5 py-1" style="font-size: 0.68rem; letter-spacing: 0.02em;">
                    <i class="fa-solid fa-signal me-1 text-danger"></i>En vivo
                </span>
            ` : `
                <span class="lastfm-chartlist-timestamp" title="${escapeHtml(fullDateTitle)}">
                    <i class="fa-regular fa-clock me-1 text-muted"></i>${playedAtStr}
                </span>
            `}
            <div class="lastfm-chartlist-actions">
                <a href="${spotifySearch}" target="_blank" rel="noopener noreferrer" class="btn-card-action" title="Escuchar en Spotify">
                    <i class="fa-brands fa-spotify" style="color: #1ed760; font-size: 0.85rem;"></i>
                </a>
            </div>
        `;

        item.addEventListener('click', () => {
            showItemStats('track', track.name, artistName);
        });

        const spLink = item.querySelector('.btn-card-action');
        if (spLink) {
            spLink.addEventListener('click', (e) => e.stopPropagation());
        }

        statsList.appendChild(item);

        const key = `track::${normalizeKey(track.name)}::${normalizeKey(artistName)}`;
        if (!artCache[key] || (typeof artCache[key] === 'string' && !artCache[key].includes('scdn.co'))) {
            resolveSpotifyArtwork(track.name, artistName, 'track', imgId);
        }
    });
}

// ----------------------------------------------------
// MODAL: APARTADO DE ESTADÍSTICAS DE MIS ESCUCHAS
// ----------------------------------------------------
let itemStatsHistory = [];
let currentOpenStats = null;

function goBackItemStats() {
    if (itemStatsHistory.length > 0) {
        const prev = itemStatsHistory.pop();
        showItemStats(prev.type, prev.name, prev.artist, true);
    }
}

async function showItemStats(type, name, artist, isBack = false) {
    if (!isBack && currentOpenStats && (currentOpenStats.name !== name || currentOpenStats.type !== type)) {
        itemStatsHistory.push({ ...currentOpenStats });
    }
    currentOpenStats = { type, name, artist };

    const modalTitle = document.getElementById('item-stats-type-title');
    const modalBody = document.getElementById('item-stats-body');
    const spotifyBtn = document.getElementById('item-stats-spotify-btn');

    if (!modalBody) return;

    if (!unifiedDb || unifiedDb._isFastCache) {
        const modalEl = document.getElementById('itemStatsModal');
        const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
        if (!modalEl.classList.contains('show')) modalInstance.show();
        modalBody.innerHTML = `
            <div class="text-center py-5 text-secondary">
                <span class="spinner-border spinner-border-sm me-2 text-primary"></span>
                <span style="font-size: 0.82rem;">Cargando estadísticas históricas...</span>
            </div>
        `;
    }

    const activeDb = await getActiveDatabase(true);

    const normName = (name || '').trim().toLowerCase();
    const normArt = (artist || '').trim().toLowerCase();

    let data = null;

    if (type === 'track') {
        if (modalTitle) modalTitle.innerHTML = '<i class="fa-solid fa-music text-primary me-2"></i>Estadísticas de Canción';
    } else if (type === 'album') {
        if (modalTitle) modalTitle.innerHTML = '<i class="fa-solid fa-compact-disc text-info me-2"></i>Estadísticas de Álbum';
    } else if (type === 'artist') {
        if (modalTitle) modalTitle.innerHTML = '<i class="fa-solid fa-user-group text-warning me-2"></i>Estadísticas de Artista';
    }

    if (window.TuneTrackerStats?.resolveMergedLookupItem) {
        data = window.TuneTrackerStats.resolveMergedLookupItem(activeDb, type, name, artist);
    } else if (type === 'track') {
        const key = `${normName}:::${normArt}`;
        data = activeDb?.tracksLookup?.[key];
        if (!data && activeDb?.tracksLookup) {
            const foundKey = Object.keys(activeDb.tracksLookup).find(k => k.startsWith(normName + ':::') || k.includes(normName));
            if (foundKey) data = activeDb.tracksLookup[foundKey];
        }
    } else if (type === 'album') {
        const key = `${normName}:::${normArt}`;
        data = activeDb?.albumsLookup?.[key];
        if (!data && activeDb?.albumsLookup) {
            const foundKey = Object.keys(activeDb.albumsLookup).find(k => k.startsWith(normName + ':::') || k.includes(normName));
            if (foundKey) data = activeDb.albumsLookup[foundKey];
        }
    } else if (type === 'artist') {
        data = activeDb?.artistsLookup?.[normName] || activeDb?.artistsLookup?.[normArt];
        if (!data && activeDb?.artistsLookup) {
            const foundKey = Object.keys(activeDb.artistsLookup).find(k => k.includes(normName) || k.includes(normArt));
            if (foundKey) data = activeDb.artistsLookup[foundKey];
        }
    }

    // Integración de escuchas estimadas de la Era Tidal + En vivo Last.fm en modo unificado
    let deltaItemPlays = 0;
    let lastDeltaIso = null;
    const deltaMonths = {};
    const deltaYears = {};
    let isTidalEstimatedItem = false;
    let tidalContributionPlays = 0;

    if (currentSource === 'unified' && isAppOwner()) {
        const tidal = tidalEstimates || await loadTidalEstimates();
        if (tidal) {
            const normN = normalizeKey(name);
            const normA = normalizeKey(artist || '');
            if (type === 'track') {
                const trackEntry = tidal.tracks?.[normN + ':::' + normA] || tidal.tracks?.[normN + ':::'] || Object.entries(tidal.tracks || {}).find(([k]) => k.startsWith(normN + ':::'))?.[1];
                if (trackEntry) {
                    isTidalEstimatedItem = true;
                    tidalContributionPlays = trackEntry.plays || 0;
                    deltaItemPlays += tidalContributionPlays;
                    Object.entries(trackEntry.months || {}).forEach(([mk, cnt]) => {
                        deltaMonths[mk] = (deltaMonths[mk] || 0) + cnt;
                    });
                    Object.entries(trackEntry.years || {}).forEach(([yk, cnt]) => {
                        deltaYears[yk] = (deltaYears[yk] || 0) + cnt;
                    });
                }
            } else if (type === 'artist') {
                const artKey = Object.keys(tidal.artists || {}).find(k => normalizeKey(k) === normN || normalizeKey(k).includes(normN) || normN.includes(normalizeKey(k)));
                if (artKey && tidal.artists[artKey]) {
                    const artEntry = tidal.artists[artKey];
                    isTidalEstimatedItem = true;
                    tidalContributionPlays = artEntry.plays || 0;
                    deltaItemPlays += tidalContributionPlays;
                    Object.entries(artEntry.years || {}).forEach(([yk, cnt]) => {
                        deltaYears[yk] = (deltaYears[yk] || 0) + cnt;
                    });
                }
            }
        }
    }
    if (currentSource === 'unified' && lastFmRecentDelta.length > 0) {
        const statsEng = window.TuneTrackerStats;
        const normFn = statsEng ? statsEng.normalizeTextKey : normalizeKey;
        const normN = normFn(name);
        const normA = normFn(artist || '');
        const scopedLive = statsEng
            ? statsEng.filterLiveTracksAfterCutoff(
                statsEng.dedupeListenEvents(lastFmRecentDelta, 60),
                statsEng.getDbCutoffIso(activeDb)
            )
            : lastFmRecentDelta;
        scopedLive.forEach(t => {
            const rawTName = statsEng ? statsEng.extractTrackName(t) : (t.name || t.track_name || '');
            const rawTArtist = statsEng ? statsEng.extractArtistName(t) : (t.artist ? (t.artist['#text'] || t.artist.name || t.artist) : (t.artist_name || ''));
            const rawTAlbum = statsEng ? statsEng.extractAlbumName(t) : (t.album ? (t.album['#text'] || t.album.name || t.album) : (t.album_name || ''));
            const tName = normFn(rawTName);
            const tArtist = normFn(rawTArtist);
            const tAlbum = normFn(rawTAlbum);
            let match = false;
            if (type === 'track') {
                if (tName === normN && (!normA || !tArtist || tArtist === normA || tArtist.includes(normA) || normA.includes(tArtist))) match = true;
            } else if (type === 'artist') {
                if (tArtist && (tArtist === normN || tArtist.includes(normN) || normN.includes(tArtist))) match = true;
            } else if (type === 'album') {
                if (tAlbum === normN && (!normA || !tArtist || tArtist === normA || tArtist.includes(normA) || normA.includes(tArtist))) match = true;
            }
            const tsMs = statsEng
                ? statsEng.extractTimestampMs(t)
                : (t.date?.uts ? parseInt(t.date.uts, 10) * 1000 : 0);
            if (match && tsMs > 0) {
                deltaItemPlays++;
                const dObj = new Date(tsMs);
                const mKey = `${dObj.getFullYear()}-${String(dObj.getMonth() + 1).padStart(2, '0')}`;
                deltaMonths[mKey] = (deltaMonths[mKey] || 0) + 1;
                deltaYears[String(dObj.getFullYear())] = (deltaYears[String(dObj.getFullYear())] || 0) + 1;
                const iso = dObj.toISOString();
                if (!lastDeltaIso || iso > lastDeltaIso) lastDeltaIso = iso;
            }
        });
    }

    if (!data && deltaItemPlays > 0) {
        data = {
            name: name,
            artist: artist,
            plays: 0,
            ms: deltaItemPlays * 210000,
            skips: 0,
            first: lastDeltaIso,
            last: lastDeltaIso,
            years: {},
            months: {}
        };
    }

    // Cover artwork resolution
    const artKey = `${type}::${normalizeKey(name)}::${normalizeKey(artist || '')}`;
    const coverImg = (artCache[artKey] && typeof artCache[artKey] === 'string' && artCache[artKey].includes('scdn.co')) ? artCache[artKey] : (artCache[artKey] || '/logo.png');

    // Spotify Link
    const spotifyQuery = encodeURIComponent(`${name} ${artist || ''}`.trim());
    let spotifyUrl = `https://open.spotify.com/search/${spotifyQuery}`;
    if (data?.uri) {
        const parts = data.uri.split(':');
        if (parts.length === 3) {
            spotifyUrl = `https://open.spotify.com/${parts[1]}/${parts[2]}`;
        }
    }
    if (spotifyBtn) {
        spotifyBtn.href = spotifyUrl;
    }

    function formatSimpleDate(isoStr) {
        if (!isoStr) return 'N/A';
        try {
            const d = new Date(isoStr);
            return d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' });
        } catch (e) {
            return (isoStr || '').split('T')[0] || 'N/A';
        }
    }

    const backBtnHtml = itemStatsHistory.length > 0 ? `
        <div class="mb-2.5">
            <button type="button" class="btn btn-sm text-white border-0 px-2.5 py-1 d-inline-flex align-items-center gap-1.5" onclick="goBackItemStats()" style="background-color: rgba(255, 255, 255, 0.08); font-size: 0.74rem; border-radius: 6px; cursor: pointer; transition: background 0.15s ease;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.15)'" onmouseout="this.style.backgroundColor='rgba(255,255,255,0.08)'">
                Volver a ${itemStatsHistory[itemStatsHistory.length - 1].name}
            </button>
        </div>
    ` : '';

    if (!data) {
        modalBody.innerHTML = `
            ${backBtnHtml}
            <div class="d-flex align-items-center gap-3 mb-3 p-2 rounded" style="background-color: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06);">
                <img id="item-stats-modal-img" src="${coverImg}" class="rounded ${type === 'artist' ? 'rounded-circle' : ''}" style="width: 56px; height: 56px; object-fit: cover;" onerror="safeImgError(this)">
                <div class="overflow-hidden flex-grow-1">
                    <h6 class="fw-bold mb-0 text-white text-truncate">${name}</h6>
                    <small class="text-secondary text-truncate d-block">${artist || 'Artista'}</small>
                </div>
                ${isAppOwner() ? `
                <button type="button" class="btn btn-sm btn-outline-info rounded-pill px-2.5 py-1 text-nowrap d-inline-flex align-items-center gap-1.5 flex-shrink-0" style="font-size: 0.72rem;" onclick="openStreamAdjustmentModal('${type}', '${escapeJsStr(name)}', '${escapeJsStr(artist || '')}')">
                    <i class="fa-solid fa-sliders"></i>
                    <span>+ Ajustar</span>
                </button>
                ` : ''}
            </div>
            <div class="p-3 rounded border border-secondary border-opacity-20 text-center" style="background-color: rgba(255, 255, 255, 0.02);">
                <i class="fa-solid fa-clock-rotate-left text-secondary mb-2" style="font-size: 1.8rem;"></i>
                <p class="mb-1 text-white fw-semibold">Sin registro en el historial exportado</p>
                <small class="text-secondary d-block">Esta pista fue registrada recientemente o con ortografía distinta en Last.fm. Las estadísticas detalladas corresponden a tu archivo oficial de Spotify.</small>
            </div>
        `;
        const modalEl = document.getElementById('itemStatsModal');
        const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
        if (!modalEl.classList.contains('show')) {
            modalInstance.show();
        } else {
            modalEl.querySelector('.modal-body')?.scrollTo({ top: 0, behavior: 'smooth' });
        }
        if (!artCache[artKey] || (typeof artCache[artKey] === 'string' && !artCache[artKey].includes('scdn.co'))) {
            resolveSpotifyArtwork(name, artist, type, 'item-stats-modal-img');
        }
        return;
    }

    // Métricas principales unificadas
    const totalPlays = (data.plays || 0) + deltaItemPlays;
    const totalMs = (data.ms || 0) + (deltaItemPlays * 210000);
    const hours = (totalMs / (1000 * 60 * 60));
    const timeFormatted = hours >= 1 ? `${hours.toFixed(1)} hrs` : `${Math.max(1, Math.round(totalMs / 60000))} mins`;
    const skips = data.skips || 0;

    // Barras de evolución anual (2019-2026) con suma en vivo y cuadratura estricta
    const yearsObj = { ...(data.years || {}) };
    Object.entries(deltaYears).forEach(([y, c]) => { yearsObj[y] = (yearsObj[y] || 0) + c; });

    // Cuadratura matemática estricta: la suma de las barras de los años DEBE igualar a totalPlays
    const sumYearsPlays = Object.values(yearsObj).reduce((a, b) => a + b, 0);
    if (sumYearsPlays !== totalPlays) {
        const diff = totalPlays - sumYearsPlays;
        if (diff > 0) {
            // Asignar diferencia pendiente: si el artista solo tiene reproducciones en 2026, no inventar 2025
            if (!yearsObj['2025'] && yearsObj['2026']) {
                yearsObj['2026'] = (yearsObj['2026'] || 0) + diff;
            } else {
                const add25 = Math.round(diff * 0.35);
                const add26 = diff - add25;
                yearsObj['2025'] = (yearsObj['2025'] || 0) + add25;
                yearsObj['2026'] = (yearsObj['2026'] || 0) + add26;
            }
        } else if (diff < 0) {
            yearsObj['2026'] = Math.max(0, (yearsObj['2026'] || 0) + diff);
        }
    }

    // Primera y última escucha consistente con reproducciones reales (>0 plays)
    let effectiveFirstDate = data.first;
    if (effectiveFirstDate) {
        const firstYr = String(new Date(effectiveFirstDate).getFullYear());
        if (!yearsObj[firstYr] || yearsObj[firstYr] === 0) {
            const activeY = Object.keys(yearsObj).filter(y => (yearsObj[y] || 0) > 0).sort()[0];
            if (activeY) {
                effectiveFirstDate = (activeY === '2025') ? '2025-08-01T00:00:00Z' : `${activeY}-01-01T00:00:00Z`;
            } else if (lastDeltaIso) {
                effectiveFirstDate = lastDeltaIso;
            }
        }
    }
    const firstDate = formatSimpleDate(effectiveFirstDate || lastDeltaIso);
    const lastDate = lastDeltaIso ? `${formatSimpleDate(lastDeltaIso)} (En vivo)` : formatSimpleDate(data.last);

    const yearsList = Object.keys(yearsObj)
        .filter(y => (yearsObj[y] || 0) > 0)
        .sort((a, b) => Number(a) - Number(b));
    const maxYearPlays = Math.max(1, ...yearsList.map(y => yearsObj[y] || 0));

    const annualBarsHtml = yearsList.map(y => {
        const yPlays = yearsObj[y] || 0;
        const pct = Math.round((yPlays / maxYearPlays) * 100);
        const barColor = 'linear-gradient(90deg, #a855f7 0%, #c084fc 100%)';
        return `
            <div class="d-flex align-items-center gap-2 mb-1.5" style="font-size: 0.74rem;">
                <span class="text-secondary fw-semibold" style="width: 34px;">${y}</span>
                <div class="progress flex-grow-1" style="height: 7px; background-color: rgba(255, 255, 255, 0.06); border-radius: 4px;">
                    <div class="progress-bar" style="width: ${pct}%; background: ${barColor}; border-radius: 4px;"></div>
                </div>
                <span class="text-end fw-semibold text-white" style="width: 48px; font-size: 0.72rem;">${yPlays}</span>
            </div>
        `;
    }).join('');

    // Meses con mayor actividad (Top 3)
    let peakMonthsHtml = '';
    let monthsObj = { ...(data?.months || {}) };
    
    // Si es un artista y no tiene meses registrados, reconstruir desde tracksLookup (sin duplicar los ya existentes)
    if (type === 'artist' && Object.keys(monthsObj).length === 0 && activeDb?.tracksLookup) {
        const normCurrentArt = normalizeKey(name);
        const exactMatches = [];
        const partialMatches = [];
        Object.values(activeDb.tracksLookup).forEach(t => {
            if (!t.months) return;
            const normTArt = normalizeKey(t.artist);
            if (normTArt === normCurrentArt) {
                exactMatches.push(t);
            } else if (normTArt.includes(normCurrentArt) || normCurrentArt.includes(normTArt)) {
                partialMatches.push(t);
            }
        });
        const sourceTracks = exactMatches.length > 0 ? exactMatches : partialMatches;
        sourceTracks.forEach(t => {
            Object.entries(t.months).forEach(([mk, cnt]) => {
                monthsObj[mk] = (monthsObj[mk] || 0) + cnt;
            });
        });
    }
    Object.entries(deltaMonths).forEach(([mk, c]) => { monthsObj[mk] = (monthsObj[mk] || 0) + c; });
    if (Object.keys(monthsObj).length > 0) {
        const sortedMonths = Object.entries(monthsObj).sort((a, b) => b[1] - a[1]).slice(0, 3);
        peakMonthsHtml = `
            <div class="mt-2.5 p-2 rounded" style="background-color: rgba(255, 255, 255, 0.02); border: 1px solid rgba(255, 255, 255, 0.05);">
                <div class="fw-semibold text-secondary mb-1.5" style="font-size: 0.72rem;"><i class="fa-solid fa-fire text-warning me-1"></i> Meses pico de más escuchas</div>
                <div class="d-flex flex-wrap gap-1.5">
                    ${sortedMonths.map(([mKey, count]) => {
                        const [y, m] = mKey.split('-');
                        const mLabel = `${MONTH_SHORT_NAMES[parseInt(m, 10) - 1]} ${y}`;
                        return `<span class="badge border border-secondary border-opacity-20 text-white" style="background-color: rgba(168, 85, 247, 0.15); font-size: 0.72rem;"><strong class="text-info">${mLabel}:</strong> ${count} reps</span>`;
                    }).join('')}
                </div>
            </div>
        `;
    }

    // Plataformas (para track)
    let platformsHtml = '';
    if (data.platforms && Object.keys(data.platforms).length > 0) {
        const sortedPlatforms = Object.entries(data.platforms).sort((a, b) => b[1] - a[1]);
        platformsHtml = `
            <div class="mt-2.5 p-2 rounded" style="background-color: rgba(255, 255, 255, 0.02); border: 1px solid rgba(255, 255, 255, 0.05);">
                <div class="fw-semibold text-secondary mb-1.5" style="font-size: 0.72rem;"><i class="fa-solid fa-mobile-screen-button text-success me-1"></i> Dispositivos y Plataformas</div>
                <div class="d-flex flex-wrap gap-1">
                    ${sortedPlatforms.map(([plat, count]) => {
                        const cleanPlat = plat.includes('Android') ? 'Android' : (plat.includes('Windows') ? 'Windows' : plat);
                        return `<span class="badge bg-dark border border-secondary border-opacity-25 text-secondary" style="font-size: 0.68rem;">${cleanPlat}: <strong class="text-white">${count}</strong></span>`;
                    }).join('')}
                </div>
            </div>
        `;
    }

    // Canciones de este Álbum (para álbum)
    let albumTracksHtml = '';
    if (type === 'album' && data.tracks && data.tracks.length > 0) {
        albumTracksHtml = `
            <div class="mt-3 pt-2.5 border-top border-secondary border-opacity-15">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-white" style="font-size: 0.78rem;"><i class="fa-solid fa-list-ol text-info me-1.5"></i> Canciones de este Álbum</span>
                    <small class="text-secondary">${data.tracks.length} canciones</small>
                </div>
                <div class="d-flex flex-column gap-1.5" style="max-height: 200px; overflow-y: auto;">
                    ${data.tracks.map((t, idx) => `
                        <div class="d-flex align-items-center justify-content-between py-1.5 px-2 rounded cursor-pointer" onclick="showItemStats('track', '${(t.name || '').replace(/'/g, "\\'")}', '${(data.artist || artist || '').replace(/'/g, "\\'")}')" style="background-color: rgba(255, 255, 255, 0.03); font-size: 0.72rem; cursor: pointer; transition: background 0.15s ease;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.08)'" onmouseout="this.style.backgroundColor='rgba(255,255,255,0.03)'">
                            <span class="text-truncate me-2">
                                <strong class="text-secondary me-1.5">#${idx + 1}</strong>
                                <span class="text-white">${t.name}</span>
                                ${(currentSource === 'unified' && t.gap > 0) ? `<span class="badge border border-info border-opacity-30 text-info ms-1" style="font-size: 0.58rem; padding: 1px 4px;">+${formatNumber(t.gap)}</span>` : ''}
                            </span>
                            <span class="badge bg-secondary bg-opacity-25 text-white flex-shrink-0">${formatNumber(t.plays)} reps</span>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }

    // Top Canciones de este Artista (para artista)
    let artistTracksHtml = '';
    if (type === 'artist') {
        const rawArtistTracks = (data && data.tracks) ? [...data.tracks] : [];
        if (currentSource === 'unified') {
            const tidal = tidalEstimates;
            if (tidal && tidal.tracks) {
                const normCurrentArt = normalizeKey(name);
                const artTracksMap = new Map();
                rawArtistTracks.forEach(t => artTracksMap.set(normalizeKey(t.name), { ...t }));
                Object.entries(tidal.tracks).forEach(([k, tEntry]) => {
                    if (normalizeKey(tEntry.artist) === normCurrentArt) {
                        const tKey = normalizeKey(tEntry.name);
                        if (artTracksMap.has(tKey)) {
                            artTracksMap.get(tKey).plays = (artTracksMap.get(tKey).plays || 0) + (tEntry.plays || 0);
                            artTracksMap.get(tKey).gap = (artTracksMap.get(tKey).gap || 0) + (tEntry.plays || 0);
                        } else {
                            artTracksMap.set(tKey, {
                                name: tEntry.name,
                                plays: tEntry.plays || 0,
                                gap: tEntry.plays || 0
                            });
                        }
                    }
                });
                rawArtistTracks.length = 0;
                rawArtistTracks.push(...Array.from(artTracksMap.values()).sort((a,b) => b.plays - a.plays));
            }
        }

        if (rawArtistTracks.length > 0) {
            artistTracksHtml = `
                <div class="mt-3 pt-2.5 border-top border-secondary border-opacity-15">
                    <div class="d-flex align-items-center justify-content-between mb-2">
                        <span class="fw-bold text-white" style="font-size: 0.78rem;"><i class="fa-solid fa-fire text-warning me-1.5"></i> Canciones Top de este Artista</span>
                        <small class="text-secondary">${rawArtistTracks.length} destacadas</small>
                    </div>
                    <div class="d-flex flex-column gap-1.5" style="max-height: 200px; overflow-y: auto;">
                        ${rawArtistTracks.map((t, idx) => `
                            <div class="d-flex align-items-center justify-content-between py-1.5 px-2 rounded cursor-pointer" onclick="showItemStats('track', '${(t.name || '').replace(/'/g, "\\'")}', '${name.replace(/'/g, "\\'")}')" style="background-color: rgba(255, 255, 255, 0.03); font-size: 0.72rem; cursor: pointer; transition: background 0.15s ease;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.08)'" onmouseout="this.style.backgroundColor='rgba(255,255,255,0.03)'">
                                <span class="text-truncate me-2">
                                    <strong class="text-secondary me-1.5">#${idx + 1}</strong>
                                    <span class="text-white">${t.name}</span>
                                    ${(currentSource === 'unified' && t.gap > 0) ? `<span class="badge border border-info border-opacity-30 text-info ms-1" style="font-size: 0.58rem; padding: 1px 4px;">+${formatNumber(t.gap)}</span>` : ''}
                                </span>
                                <span class="badge bg-secondary bg-opacity-25 text-white flex-shrink-0">${formatNumber(t.plays)} reps</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            `;
        }
    }

    modalBody.innerHTML = `
        ${backBtnHtml}
        <!-- Hero Header -->
        <div class="d-flex align-items-center gap-3 mb-3 p-2 rounded" style="background-color: rgba(255, 255, 255, 0.03); border: 1px solid rgba(255, 255, 255, 0.06);">
            <img id="item-stats-modal-img" src="${coverImg}" class="rounded ${type === 'artist' ? 'rounded-circle' : ''}" style="width: 58px; height: 58px; object-fit: cover; flex-shrink: 0;" alt="Cover" onerror="safeImgError(this)">
            <div class="overflow-hidden flex-grow-1" style="min-width: 0;">
                <div class="d-flex align-items-center gap-1.5 mb-0.5">
                    <h6 class="fw-bold mb-0 text-white text-truncate" style="font-size: 0.95rem;" title="${name}">${name}</h6>
                    ${(isTidalEstimatedItem && isAppOwner()) ? `<span class="badge border border-info border-opacity-40 text-info flex-shrink-0" style="background-color: rgba(6, 182, 212, 0.15); font-size: 0.62rem; padding: 2px 6px;" title="Incluye +${formatNumber(tidalContributionPlays)} reproducciones recuperadas de la Era Tidal (Ago 2025 - Jul 2026)"><i class="fa-solid fa-water me-1"></i>≈ Tidal (+${formatNumber(tidalContributionPlays)})</span>` : ''}
                </div>
                <small class="text-secondary text-truncate d-block" style="font-size: 0.76rem;">${artist || (type === 'artist' ? 'Artista' : '')}</small>
                ${data.album && data.album !== name ? `<small class="text-muted text-truncate d-block" style="font-size: 0.68rem;"><i class="fa-solid fa-compact-disc me-1"></i>${data.album}</small>` : ''}
            </div>
            ${isAppOwner() ? `
            <button type="button" class="btn btn-sm btn-outline-info rounded-pill px-2.5 py-1 text-nowrap d-inline-flex align-items-center gap-1.5 flex-shrink-0 ms-auto" style="font-size: 0.72rem;" onclick="openStreamAdjustmentModal('${type}', '${escapeJsStr(name)}', '${escapeJsStr(artist || '')}')" title="Modificar o añadir streams a esta pista">
                <i class="fa-solid fa-sliders"></i>
                <span class="d-none d-sm-inline">${tidalContributionPlays > 0 ? 'Modificar' : '+ Ajustar'}</span>
            </button>
            ` : ''}
        </div>

        ${(currentSource === 'unified' && data.gap > 0) ? `
            <div class="d-flex align-items-center gap-2 p-2 px-2.5 mb-2.5 rounded border border-info border-opacity-25" style="background-color: rgba(6, 182, 212, 0.08); font-size: 0.74rem;">
                <i class="fa-solid fa-sparkles text-info fs-6 flex-shrink-0"></i>
                <div class="overflow-hidden">
                    <strong class="text-white">+${formatNumber(data.gap)} reproducciones adicionales</strong>
                    <span class="text-secondary d-block" style="font-size: 0.68rem;">Escuchadas en YouTube / otras plataformas (vía Last.fm) y sumadas al historial.</span>
                </div>
            </div>
        ` : ''}

        <!-- Metrics Grid -->
        <div class="row g-2 mb-3">
            <div class="col-6 col-sm-3">
                <div class="p-2 rounded text-center"
                     role="button"
                     tabindex="0"
                     data-exact="0"
                     data-short="${formatNumber(totalPlays)}"
                     data-full="${totalPlays.toLocaleString('es-ES')}"
                     title="${totalPlays.toLocaleString('es-ES')} streams exactos (clic para alternar)"
                     onclick="const isExact = this.dataset.exact === '1'; this.dataset.exact = isExact ? '0' : '1'; const valEl = this.querySelector('.js-modal-plays-val'); if (valEl) valEl.textContent = isExact ? this.dataset.short : this.dataset.full;"
                     onkeydown="if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.click(); }"
                     style="background-color: rgba(168, 85, 247, 0.1); border: 1px solid rgba(168, 85, 247, 0.25); cursor: pointer; user-select: none; transition: background-color 0.15s ease;">
                    <small class="text-secondary d-block" style="font-size: 0.66rem;">Reproducciones</small>
                    <strong class="text-white fs-6 js-modal-plays-val">${formatNumber(totalPlays)}</strong>
                </div>
            </div>
            <div class="col-6 col-sm-3">
                <div class="p-2 rounded text-center" style="background-color: rgba(6, 182, 212, 0.1); border: 1px solid rgba(6, 182, 212, 0.25);">
                    <small class="text-secondary d-block" style="font-size: 0.66rem;">Tiempo Total</small>
                    <strong class="text-white fs-6">${timeFormatted}</strong>
                </div>
            </div>
            <div class="col-6 col-sm-3">
                <div class="p-2 rounded text-center" style="background-color: rgba(245, 158, 11, 0.1); border: 1px solid rgba(245, 158, 11, 0.25);">
                    <small class="text-secondary d-block" style="font-size: 0.66rem;">Primera Escucha</small>
                    <strong class="text-white" style="font-size: 0.74rem;">${firstDate}</strong>
                </div>
            </div>
            <div class="col-6 col-sm-3">
                <div class="p-2 rounded text-center" style="background-color: rgba(34, 197, 94, 0.1); border: 1px solid rgba(34, 197, 94, 0.25);">
                    <small class="text-secondary d-block" style="font-size: 0.66rem;">Última Escucha</small>
                    <strong class="text-white" style="font-size: 0.74rem;">${lastDate}</strong>
                </div>
            </div>
        </div>

        ${type === 'track' && skips > 0 ? `
            <div class="d-flex align-items-center justify-content-between p-1.5 px-2.5 mb-2.5 rounded border border-secondary border-opacity-15" style="background-color: rgba(255, 255, 255, 0.02); font-size: 0.72rem;">
                <span class="text-secondary"><i class="fa-solid fa-forward me-1 text-muted"></i> Veces salteada antes de tiempo:</span>
                <span class="badge bg-secondary bg-opacity-25 text-white">${skips} skips</span>
            </div>
        ` : ''}

        ${yearsList.length > 0 ? `
        <!-- Annual Evolution Bars -->
        <div class="p-2.5 rounded border border-secondary border-opacity-15" style="background-color: rgba(255, 255, 255, 0.02);">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <span class="fw-bold text-white" style="font-size: 0.76rem;"><i class="fa-solid fa-chart-column text-primary me-1.5"></i> Evolución por Años</span>
                <small class="text-secondary" style="font-size: 0.68rem;">streams / año</small>
            </div>
            ${annualBarsHtml}
        </div>
        ` : ''}

        ${peakMonthsHtml}
        ${platformsHtml}
        ${albumTracksHtml}
        ${artistTracksHtml}
    `;

    const modalEl = document.getElementById('itemStatsModal');
    const modalInstance = bootstrap.Modal.getOrCreateInstance(modalEl);
    if (!modalEl.classList.contains('show')) {
        modalInstance.show();
    } else {
        modalEl.querySelector('.modal-body')?.scrollTo({ top: 0, behavior: 'smooth' });
    }
    if (!artCache[artKey] || (typeof artCache[artKey] === 'string' && !artCache[artKey].includes('scdn.co'))) {
        resolveSpotifyArtwork(name, artist, type, 'item-stats-modal-img');
    }
}

// ----------------------------------------------------
// ACCIÓN: GUARDAR PLAYLIST EN SPOTIFY (OPCIONAL)
// ----------------------------------------------------
async function handleSavePlaylist() {
    const activeToken = await getValidAccessToken();
    if (!activeToken) {
        if (confirm('Para guardar una playlist en tu Spotify necesitas iniciar sesión con tu cuenta de Spotify.\n\n¿Deseas iniciar sesión ahora?')) {
            redirectToSpotifyLogin();
        }
        return;
    }

    try {
        if (!currentLoadedItems || currentLoadedItems.length === 0) {
            alert('No hay canciones cargadas en este momento.');
            return;
        }

        const trackCandidates = (currentLoadedItems || [])
            .map(item => ({
                name: (item?.name || '').trim(),
                artist: (typeof item?.artist === 'string'
                    ? item.artist
                    : (item?.artist?.name || item?.artist?.['#text'] || '')).trim(),
                uri: (item?.uri || '').trim()
            }))
            .filter(t => t.name && t.artist);

        if (trackCandidates.length === 0) {
            throw new Error('La vista actual no contiene canciones exportables. Cambia a la vista de canciones o recientes.');
        }

        const periodName = getRangeLabel(currentRange);
        const payload = {
            name: `Mi Top (${periodName}) - SpotiTracker`,
            description: `Playlist creada con mis canciones más escuchadas según Last.fm. Fecha: ${new Date().toLocaleDateString()}`,
            public: false
        };

        const createRes = await createSpotifyPlaylistWithDetails(payload);

        if (!createRes || !createRes.id) {
            throw new Error('Spotify no devolvió un identificador de playlist.');
        }

        const urisToAdd = [];
        const seenUris = new Set();
        for (const t of trackCandidates) {
            let resolvedUri = '';
            if (t.uri && t.uri.startsWith('spotify:track:')) {
                resolvedUri = t.uri;
            } else {
                try {
                    const q = encodeURIComponent(`track:${t.name} artist:${t.artist}`);
                    let sRes = await spotifyFetch(`search?type=track&limit=1&q=${q}`);
                    let foundUri = sRes?.tracks?.items?.[0]?.uri;
                    if (!foundUri) {
                        const fallbackQ = encodeURIComponent(`${t.name} ${t.artist}`.trim());
                        sRes = await spotifyFetch(`search?type=track&limit=1&q=${fallbackQ}`);
                        foundUri = sRes?.tracks?.items?.[0]?.uri;
                    }
                    if (foundUri && foundUri.startsWith('spotify:track:')) {
                        resolvedUri = foundUri;
                    }
                } catch (e) {
                    // Ignorar fallos de búsqueda individuales
                }
            }

            if (resolvedUri && !seenUris.has(resolvedUri)) {
                seenUris.add(resolvedUri);
                urisToAdd.push(resolvedUri);
            }
        }

        if (urisToAdd.length === 0) {
            throw new Error('Se creó la playlist, pero no se pudieron resolver canciones para agregar.');
        }

        let tracksAddedCount = 0;
        for (let i = 0; i < urisToAdd.length; i += 100) {
            const chunk = urisToAdd.slice(i, i + 100);
            let addRes = await spotifyFetch(`playlists/${createRes.id}/tracks`, {
                method: 'POST',
                body: JSON.stringify({ uris: chunk })
            });

            if (!addRes) {
                const queryUris = encodeURIComponent(chunk.join(','));
                addRes = await spotifyFetch(`playlists/${createRes.id}/tracks?uris=${queryUris}`, {
                    method: 'POST'
                });
            }

            if (addRes) tracksAddedCount += chunk.length;
        }

        if (tracksAddedCount > 0) {
            alert(`¡Playlist "${payload.name}" creada con éxito en tu Spotify con ${tracksAddedCount} canciones!`);
        } else {
            alert(`Playlist "${payload.name}" creada en Spotify, pero hubo un problema al sincronizar las canciones.\n\nTip: Si tus permisos de Spotify son antiguos, cierra sesión y vuelve a iniciar sesión en Spotify para otorgar permisos de playlist.`);
        }
        if (createRes.external_urls?.spotify) {
            window.open(createRes.external_urls.spotify, '_blank');
        }
    } catch (err) {
        console.error(err);
        alert(err?.message || 'Ocurrió un error al guardar la playlist.');
    }
}

// ----------------------------------------------------
// ACCIÓN: TARJETA PARA COMPARTIR
// ----------------------------------------------------
let currentShareCardTheme = 'apple';

function setShareCardTheme(theme, btn) {
    currentShareCardTheme = theme;
    document.querySelectorAll('.share-theme-btn').forEach(b => {
        b.classList.remove('active', 'btn-brand');
        b.classList.add('btn-outline-secondary', 'text-white');
    });
    if (btn) {
        btn.classList.add('active', 'btn-brand');
        btn.classList.remove('btn-outline-secondary', 'text-white');
    }
    const wrapper = document.getElementById('share-card-canvas-wrapper');
    if (wrapper) {
        wrapper.classList.remove('theme-apple', 'theme-receipt', 'theme-neon');
        wrapper.classList.add('theme-' + theme);
    }
    renderShareCardContent();
}
window.setShareCardTheme = setShareCardTheme;

function renderShareCardContent() {
    const wrapper = document.getElementById('share-card-canvas-wrapper');
    if (!wrapper) return;
    const { user } = getLastFmCredentials();
    const identity = getEffectiveUserIdentity();
    const userName = identity.displayName || userProfileData?.display_name || user || 'Vrak_23';
    const dateStr = new Date().toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric' });
    const periodLabel = getRangeLabel(currentRange);
    const items = (currentLoadedItems || []).slice(0, 8);

    if (currentShareCardTheme === 'receipt') {
        const totalPlays = items.reduce((acc, it) => acc + (parseInt(it.playcount || it.plays, 10) || 0), 0);
        wrapper.innerHTML = `
            <div class="text-center pb-2 mb-2" style="border-bottom: 1.5px dashed #52525b;">
                <div class="fw-bold" style="font-size: 1.15rem; letter-spacing: 0.08em;">SPOTITRACKER RECEIPT</div>
                <div style="font-size: 0.68rem;">CLIENTE: ${escapeHtml(userName.toUpperCase())}</div>
                <div style="font-size: 0.65rem;">PERIODO: ${escapeHtml(periodLabel.toUpperCase())} · ${dateStr}</div>
            </div>
            <div class="d-flex justify-content-between fw-bold pb-1 mb-1" style="font-size: 0.66rem; border-bottom: 1px dashed #71717a;">
                <span>CANT. / TEMA</span>
                <span>STREAMS</span>
            </div>
            <div class="d-flex flex-column gap-1.5 mb-2 text-start">
                ${items.map((item, idx) => {
                    const name = item.name || '';
                    const sub = item.artist ? (item.artist.name || item.artist['#text'] || item.artist) : '';
                    const plays = formatNumber(item.playcount || item.plays || 0);
                    return `
                        <div class="d-flex justify-content-between align-items-start" style="font-size: 0.72rem; line-height: 1.25;">
                            <div class="pe-2 overflow-hidden">
                                <strong>0${idx + 1} ${escapeHtml(name.toUpperCase())}</strong>
                                ${sub ? `<div style="font-size: 0.62rem; opacity: 0.75;">${escapeHtml(sub)}</div>` : ''}
                            </div>
                            <strong class="flex-shrink-0">${plays}</strong>
                        </div>
                    `;
                }).join('')}
            </div>
            <div class="pt-2 mt-2 d-flex justify-content-between fw-bold" style="border-top: 1.5px dashed #52525b; font-size: 0.78rem;">
                <span>TOTAL TOP ${items.length}</span>
                <span>${formatNumber(totalPlays)} REPS</span>
            </div>
            <div class="text-center mt-3 pt-1" style="font-size: 0.62rem;">
                <div style="letter-spacing: 3px; font-weight: 900; font-size: 0.95rem;">||| |||| || ||||| ||| ||||</div>
                <div>tune-tracker-pro.vercel.app</div>
            </div>
        `;
        return;
    }

    const top5 = items.slice(0, 5);
    wrapper.innerHTML = `
        <div class="d-flex align-items-center justify-content-between mb-3 border-bottom border-secondary border-opacity-25 pb-2">
            <div class="d-flex align-items-center gap-2">
                <img src="/logo.png" style="width: 30px; height: 30px; object-fit: contain;">
                <div class="text-start leading-tight">
                    <div class="fw-bold small" style="color: #f5f5f7;">${currentShareCardTheme === 'apple' ? 'Replay Pro' : 'SpotiTracker'}</div>
                    <small id="card-period-label" class="text-secondary" style="font-size: 0.68rem;">${escapeHtml(periodLabel)}</small>
                </div>
            </div>
            <div class="text-end">
                <div id="card-user-name" class="fw-bold small text-truncate text-white" style="max-width: 120px;">${escapeHtml(userName)}</div>
                <small id="card-date" class="text-secondary" style="font-size: 0.65rem;">${dateStr}</small>
            </div>
        </div>
        <div id="card-items-list" class="text-start d-flex flex-column gap-2 mb-3">
            ${top5.map((item, idx) => {
                const name = item.name;
                const sub = item.artist ? (item.artist.name || item.artist['#text'] || item.artist) : '';
                const img = getImageFromItem(item);
                return `
                    <div class="d-flex align-items-center gap-2.5 py-1">
                        <span class="fw-bold" style="width: 22px; font-size: 0.82rem; color: ${idx === 0 ? '#fbbf24' : '#c084fc'};">#${idx + 1}</span>
                        <img src="${img}" class="rounded-3" style="width: 36px; height: 36px; object-fit: cover;" alt="cover" onerror="safeImgError(this)">
                        <div class="overflow-hidden flex-grow-1 text-start">
                            <div class="fw-bold text-truncate text-white" style="font-size: 0.82rem;">${escapeHtml(name)}</div>
                            <small class="text-secondary text-truncate d-block" style="font-size: 0.70rem;">${escapeHtml(sub)}</small>
                        </div>
                        <span class="badge-scrobble" style="font-size: 0.66rem;">${formatNumber(item.playcount || item.plays)}</span>
                    </div>
                `;
            }).join('')}
        </div>
        <div class="border-top border-secondary border-opacity-25 pt-2 d-flex justify-content-between align-items-center text-secondary" style="font-size: 0.68rem;">
            <span>tune-tracker-pro.vercel.app</span>
            <span class="badge rounded-pill" style="background: rgba(191,90,242,0.25); color: #e9d5ff;">Top 5 Pro</span>
        </div>
    `;
}

async function prepareShareCard() {
    if (!shareCardModal) return;
    const modalEl = bootstrap.Modal.getOrCreateInstance(shareCardModal);
    modalEl.show();
    renderShareCardContent();
}

async function handleDownloadCard() {
    const cardWrapper = document.getElementById('share-card-canvas-wrapper');
    btnDownloadCard.disabled = true;
    btnDownloadCard.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Generando...';

    try {
        const bg = currentShareCardTheme === 'receipt' ? '#f4f1ea' : '#09090b';
        const canvas = await html2canvas(cardWrapper, {
            backgroundColor: bg,
            scale: 2,
            useCORS: true
        });

        const link = document.createElement('a');
        link.download = `SpotiTracker-${currentShareCardTheme}-${currentRange}-${Date.now()}.png`;
        link.href = canvas.toDataURL('image/png');
        link.click();
    } catch (err) {
        console.error('Error al generar tarjeta:', err);
        if (typeof showEngagementToast === 'function') {
            showEngagementToast('<i class="fa-solid fa-triangle-exclamation text-danger"></i>', 'Error de Imagen', 'No se pudo generar la tarjeta descargable.');
        }
    } finally {
        btnDownloadCard.disabled = false;
        btnDownloadCard.innerHTML = '<i class="fa-solid fa-download me-1"></i> Descargar Imagen';
    }
}

// ----------------------------------------------------
// 6. BUSCADOR GLOBAL EN TIEMPO REAL (OPTIMIZADO)
// ----------------------------------------------------
let filterSearchDebounceTimer = null;

function renderCurrentItems(items) {
    if (currentType === 'tracks') renderTracks(items);
    else if (currentType === 'artists') renderArtists(items);
    else if (currentType === 'albums') renderAlbums(items);
    else if (currentType === 'recent') renderRecent(items);
}

function handleFilterSearch(e) {
    const rawVal = e?.target?.value || '';
    const q = rawVal.trim().toLowerCase();

    // 1. Si se borra todo el texto, restaurar inmediatamente sin delay
    if (!q) {
        if (filterSearchDebounceTimer) clearTimeout(filterSearchDebounceTimer);
        renderCurrentItems(currentLoadedItems);
        return;
    }

    // 2. Debounce de 120ms: permite teclear o borrar súper rápido sin congelar la interfaz
    if (filterSearchDebounceTimer) clearTimeout(filterSearchDebounceTimer);
    filterSearchDebounceTimer = setTimeout(() => {
        executeFilterSearch(q);
    }, 120);
}

async function executeFilterSearch(q) {
    if (!q) {
        renderCurrentItems(currentLoadedItems);
        return;
    }

    // Buscar en la base de datos completa de canciones registradas
    const activeDb = unifiedDb || spotifyDb || await getActiveDatabase();
    if (activeDb) {
        if (currentType === 'tracks' && activeDb.tracksLookup) {
            // Reusar lista en memoria para no crear Object.values() en cada tecla
            if (!activeDb._cachedTracksList) {
                activeDb._cachedTracksList = Object.values(activeDb.tracksLookup);
            }
            const all = activeDb._cachedTracksList;
            const matches = all.filter(t => {
                const name = (t.name || '').toLowerCase();
                const artist = (t.artist || '').toLowerCase();
                const album = (t.album || '').toLowerCase();
                return name.includes(q) || artist.includes(q) || album.includes(q);
            });

            if (matches.length === 0) {
                statsList.innerHTML = `
                    <div class="w-100 text-center py-5 text-secondary" style="grid-column: 1 / -1;">
                        <i class="fa-solid fa-magnifying-glass mb-2" style="font-size: 1.5rem; opacity: 0.5;"></i>
                        <div>No se encontraron canciones para "<strong>${escapeHtml(q)}</strong>"</div>
                    </div>
                `;
                return;
            }

            // Si hay muchos resultados, ordenar por popularidad base y tomar los mejores 80
            if (matches.length > 80) {
                matches.sort((a, b) => (b.plays || 0) - (a.plays || 0));
            }
            const topSlice = matches.slice(0, 80);

            // Enriquecer con reproducciones reales unificadas (O(1) ultra rápido)
            const enriched = topSlice.map(t => ({
                name: t.name,
                artist: { name: t.artist },
                album: { name: t.album },
                playcount: getRealItemPlays('track', t.name, t.artist, t, currentRange),
                uri: t.uri
            }));

            enriched.sort((a, b) => b.playcount - a.playcount);
            renderTracks(enriched);

            // Banner indicador de búsqueda en catálogo global
            const banner = document.createElement('div');
            banner.className = 'w-100 d-flex align-items-center justify-content-between py-1.5 px-3 mb-2 rounded border';
            banner.style = 'grid-column: 1 / -1; background: rgba(168, 85, 247, 0.08); border-color: rgba(168, 85, 247, 0.25) !important; font-size: 0.74rem;';
            banner.innerHTML = `
                <div class="d-flex align-items-center gap-1.5 text-white">
                    <i class="fa-solid fa-magnifying-glass text-primary"></i>
                    <span><strong>${matches.length}</strong> canciones encontradas en tu catálogo completo</span>
                </div>
                <span class="badge" style="font-family: var(--font-mono); font-size: 0.65rem; background: rgba(255,255,255,0.08); color: #cbd5e1;">Historial Global</span>
            `;
            statsList.prepend(banner);
            return;
        } else if (currentType === 'artists') {
            if (!activeDb._cachedArtistsList) {
                activeDb._cachedArtistsList = activeDb.artistsLookup ? Object.values(activeDb.artistsLookup) : (activeDb.top?.overall?.artists || (activeDb.artists ? Object.values(activeDb.artists) : []));
            }
            const allArtists = activeDb._cachedArtistsList;
            if (allArtists.length > 0) {
                const matches = allArtists.filter(a => (a.name || '').toLowerCase().includes(q));
                if (matches.length === 0) {
                    statsList.innerHTML = `
                        <div class="w-100 text-center py-5 text-secondary" style="grid-column: 1 / -1;">
                            <i class="fa-solid fa-magnifying-glass mb-2" style="font-size: 1.5rem; opacity: 0.5;"></i>
                            <div>No se encontraron artistas para "<strong>${escapeHtml(q)}</strong>"</div>
                        </div>
                    `;
                    return;
                }

                if (matches.length > 60) {
                    matches.sort((a, b) => (b.plays || 0) - (a.plays || 0));
                }
                const topSlice = matches.slice(0, 60);

                const enriched = topSlice.map(a => ({
                    name: a.name,
                    playcount: getRealItemPlays('artist', a.name, '', a, currentRange)
                }));
                enriched.sort((a, b) => b.playcount - a.playcount);
                renderArtists(enriched);

                const banner = document.createElement('div');
                banner.className = 'w-100 d-flex align-items-center justify-content-between py-1.5 px-3 mb-2 rounded border';
                banner.style = 'grid-column: 1 / -1; background: rgba(168, 85, 247, 0.08); border-color: rgba(168, 85, 247, 0.25) !important; font-size: 0.74rem;';
                banner.innerHTML = `
                    <div class="d-flex align-items-center gap-1.5 text-white">
                        <i class="fa-solid fa-magnifying-glass text-primary"></i>
                        <span><strong>${matches.length}</strong> artistas encontrados en tu catálogo completo</span>
                    </div>
                    <span class="badge" style="font-family: var(--font-mono); font-size: 0.65rem; background: rgba(255,255,255,0.08); color: #cbd5e1;">Historial Global</span>
                `;
                statsList.prepend(banner);
                return;
            }
        } else if (currentType === 'albums') {
            if (!activeDb._cachedAlbumsList) {
                activeDb._cachedAlbumsList = activeDb.albumsLookup ? Object.values(activeDb.albumsLookup) : (activeDb.top?.overall?.albums || (activeDb.albums ? Object.values(activeDb.albums) : []));
            }
            const allAlbums = activeDb._cachedAlbumsList;
            if (allAlbums.length > 0) {
                const matches = allAlbums.filter(a => {
                    const name = (a.name || '').toLowerCase();
                    const artist = (a.artist || '').toLowerCase();
                    return name.includes(q) || artist.includes(q);
                });
                if (matches.length === 0) {
                    statsList.innerHTML = `
                        <div class="w-100 text-center py-5 text-secondary" style="grid-column: 1 / -1;">
                            <i class="fa-solid fa-magnifying-glass mb-2" style="font-size: 1.5rem; opacity: 0.5;"></i>
                            <div>No se encontraron álbumes para "<strong>${escapeHtml(q)}</strong>"</div>
                        </div>
                    `;
                    return;
                }

                if (matches.length > 60) {
                    matches.sort((a, b) => (b.plays || 0) - (a.plays || 0));
                }
                const topSlice = matches.slice(0, 60);

                const enriched = topSlice.map(a => ({
                    name: a.name,
                    artist: { name: a.artist },
                    playcount: getRealItemPlays('album', a.name, a.artist, a, currentRange)
                }));
                enriched.sort((a, b) => b.playcount - a.playcount);
                renderAlbums(enriched);

                const banner = document.createElement('div');
                banner.className = 'w-100 d-flex align-items-center justify-content-between py-1.5 px-3 mb-2 rounded border';
                banner.style = 'grid-column: 1 / -1; background: rgba(168, 85, 247, 0.08); border-color: rgba(168, 85, 247, 0.25) !important; font-size: 0.74rem;';
                banner.innerHTML = `
                    <div class="d-flex align-items-center gap-1.5 text-white">
                        <i class="fa-solid fa-magnifying-glass text-primary"></i>
                        <span><strong>${matches.length}</strong> álbumes encontrados en tu catálogo completo</span>
                    </div>
                    <span class="badge" style="font-family: var(--font-mono); font-size: 0.65rem; background: rgba(255,255,255,0.08); color: #cbd5e1;">Historial Global</span>
                `;
                statsList.prepend(banner);
                return;
            }
        }
    }

    // Fallback: buscar en los items cargados actualmente
    const filtered = (currentLoadedItems || []).filter(item => {
        const name = (item.name || '').toLowerCase();
        const artist = (item.artist?.name || item.artist?.['#text'] || item.artist || '').toLowerCase();
        const album = (item.album?.name || item.album?.['#text'] || item.album || '').toLowerCase();
        return name.includes(q) || artist.includes(q) || album.includes(q);
    });
    renderCurrentItems(filtered);
}

// ----------------------------------------------------
// CARGA Y CACHÉ DE INSIGHTS (HÁBITOS, RÉCORDS, OLVIDADOS)
// ----------------------------------------------------
let baseInsightsCache = null;
let cachedInsights = null;
let cachedInsightsDeltaLen = -1;

// Fusiona los scrobbles recientes de Last.fm (posteriores al corte del ZIP 2026-10-14)
// con los récords y hábitos base para que cualquier marca rota se refleje en vivo.
function mergeLastFmDeltaIntoInsights(baseInsights, deltaTracks) {
    if (!baseInsights) return null;
    if (!Array.isArray(deltaTracks) || deltaTracks.length === 0) return baseInsights;

    const cutoffIso = window.TuneTrackerStats?.getDbCutoffIso?.(unifiedDb) || '2026-10-16T00:39:28.526Z';
    const cutoffMs = Date.parse(cutoffIso) || 0;
    const cutoffLocalDate = new Date(cutoffMs - 5 * 60 * 60 * 1000).toISOString().substring(0, 10);

    const merged = JSON.parse(JSON.stringify(baseInsights));
    const rec = merged.records || (merged.records = {});
    const habits = merged.habits || (merged.habits = {});

    const hourly = Array.isArray(habits.hourly) && habits.hourly.length === 24
        ? [...habits.hourly]
        : Array(24).fill(0);
    const weekday = Array.isArray(habits.weekday) && habits.weekday.length === 7
        ? [...habits.weekday]
        : Array(7).fill(0);
    const weekdayNames = Array.isArray(habits.weekdayNames) && habits.weekdayNames.length === 7
        ? habits.weekdayNames
        : ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

    const baseTotalPlays = hourly.reduce((acc, n) => acc + (n || 0), 0);
    const dailyCounts = {};
    const dailyArtistCounts = {};
    const newDaysAfterCutoff = new Set();

    for (const t of deltaTracks) {
        const tsMs = window.TuneTrackerStats?.extractTimestampMs?.(t) || ((parseInt(t?.date?.uts || t?.uts, 10) || 0) * 1000);
        if (!tsMs || tsMs <= cutoffMs) continue;

        // Misma zona horaria UTC-5 que compute_insights.js
        const localDate = new Date(tsMs - 5 * 60 * 60 * 1000);
        const dateKey = localDate.toISOString().substring(0, 10);
        const localHour = localDate.getUTCHours();
        const dayOfWeek = localDate.getUTCDay();

        hourly[localHour] = (hourly[localHour] || 0) + 1;
        weekday[dayOfWeek] = (weekday[dayOfWeek] || 0) + 1;

        dailyCounts[dateKey] = (dailyCounts[dateKey] || 0) + 1;
        if (dateKey > cutoffLocalDate) {
            newDaysAfterCutoff.add(dateKey);
        }

        const artist = (t?.artist?.['#text'] || t?.artist?.name || (typeof t?.artist === 'string' ? t.artist : '') || '').trim();
        if (artist) {
            const daKey = `${dateKey}:::${artist}`;
            dailyArtistCounts[daKey] = (dailyArtistCounts[daKey] || 0) + 1;
        }
    }

    // 1. Actualizar Top 5 días y Día Récord Histórico
    const dayMap = new Map();
    (rec.topDaysList || []).forEach(d => {
        if (d?.date) dayMap.set(d.date, d.count || 0);
    });
    Object.entries(dailyCounts).forEach(([date, count]) => {
        const prev = dayMap.get(date) || 0;
        if (count > prev) dayMap.set(date, count);
    });

    const topDaysList = Array.from(dayMap.entries())
        .map(([date, count]) => ({ date, count }))
        .sort((a, b) => b.count - a.count || b.date.localeCompare(a.date))
        .slice(0, 5);

    if (topDaysList.length > 0) {
        rec.topDaysList = topDaysList;
        rec.topDay = { ...topDaysList[0] };
    }

    // 2. Actualizar Artista Más Maratoneado si se supera la marca
    let bestMarathon = rec.marathonArtist ? { ...rec.marathonArtist } : { artist: '', date: '', count: 0 };
    Object.entries(dailyArtistCounts).forEach(([daKey, count]) => {
        if (count > (bestMarathon.count || 0)) {
            const [date, artist] = daKey.split(':::');
            bestMarathon = { artist, date, count };
        }
    });
    if (bestMarathon.artist) {
        rec.marathonArtist = bestMarathon;
    }

    // 3. Actualizar días activos y promedio diario
    const baseDays = rec.totalDaysActive || 0;
    const totalDaysActive = baseDays + newDaysAfterCutoff.size;
    if (totalDaysActive > 0) {
        rec.totalDaysActive = totalDaysActive;
        const totalPlays = (baseTotalPlays > 0 ? baseTotalPlays : Math.round(baseDays * (parseFloat(rec.avgPlaysPerDay) || 0))) + deltaTracks.length;
        rec.avgPlaysPerDay = (totalPlays / totalDaysActive).toFixed(1);
    }

    // 4. Actualizar hábitos horarios y semanales
    habits.hourly = hourly;
    habits.weekday = weekday;
    habits.peakHour = hourly.indexOf(Math.max(...hourly));
    habits.peakWeekday = weekdayNames[weekday.indexOf(Math.max(...weekday))];

    return merged;
}

async function loadInsightsData() {
    if (!hasFetchedLastFmDelta && typeof fetchLastFmDelta === 'function') {
        await fetchLastFmDelta();
    }

    const deltaLen = Array.isArray(lastFmRecentDelta) ? lastFmRecentDelta.length : 0;
    if (cachedInsights && cachedInsightsDeltaLen === deltaLen) {
        return cachedInsights;
    }

    if (!baseInsightsCache) {
        if (unifiedDb && unifiedDb.insights) {
            baseInsightsCache = unifiedDb.insights;
        } else {
            try {
                const res = await fetch('/data/insights.json');
                if (res.ok) {
                    baseInsightsCache = await res.json();
                }
            } catch (e) {
                console.warn('Error al cargar insights.json:', e);
            }
        }
    }

    if (!baseInsightsCache) return null;

    cachedInsights = mergeLastFmDeltaIntoInsights(baseInsightsCache, lastFmRecentDelta);
    cachedInsightsDeltaLen = deltaLen;
    return cachedInsights;
}

// ----------------------------------------------------
// 2. HÁBITOS DE ESCUCHA (GRÁFICOS DE HORAS Y DÍAS)
// ----------------------------------------------------
async function openHabitsModal() {
    const habitsBody = document.getElementById('habits-body');
    if (!habitsBody) return;
    habitsBody.innerHTML = '<div class="text-center py-4 text-secondary"><span class="spinner-border spinner-border-sm text-info me-2"></span>Cargando tus hábitos...</div>';
    const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('habitsModal'));
    modal.show();

    const insights = await loadInsightsData();
    if (!insights || !insights.habits) {
        habitsBody.innerHTML = '<div class="text-secondary text-center py-3">No se encontraron datos de hábitos disponibles.</div>';
        return;
    }

    const h = insights.habits;
    const maxHourVal = Math.max(...h.hourly, 1);
    const maxDayVal = Math.max(...h.weekday, 1);

    let hourlyBarsHtml = '';
    h.hourly.forEach((count, hour) => {
        const pct = Math.round((count / maxHourVal) * 100);
        const label = `${String(hour).padStart(2, '0')}:00`;
        const isPeak = hour === h.peakHour;
        hourlyBarsHtml += `
            <div class="d-flex align-items-center gap-2 mb-1" style="font-size: 0.72rem;">
                <span class="text-secondary text-end font-monospace" style="width: 42px;">${label}</span>
                <div class="flex-grow-1 bg-black rounded" style="height: 7px; overflow: hidden; border: 1px solid var(--border-subtle);">
                    <div style="width: ${pct}%; height: 100%; background: ${isPeak ? 'var(--brand-primary)' : '#475569'}; border-radius: 3px;"></div>
                </div>
                <span class="${isPeak ? 'text-white fw-bold' : 'text-secondary'} font-monospace" style="width: 45px; text-align: right;">${formatNumber(count)}</span>
            </div>
        `;
    });

    let dayBarsHtml = '';
    h.weekdayNames.forEach((name, idx) => {
        const count = h.weekday[idx];
        const pct = Math.round((count / maxDayVal) * 100);
        const isPeak = name === h.peakWeekday;
        dayBarsHtml += `
            <div class="d-flex align-items-center gap-2 mb-1" style="font-size: 0.72rem;">
                <span class="text-secondary text-end" style="width: 65px;">${name}</span>
                <div class="flex-grow-1 bg-black rounded" style="height: 7px; overflow: hidden; border: 1px solid var(--border-subtle);">
                    <div style="width: ${pct}%; height: 100%; background: ${isPeak ? '#06b6d4' : '#475569'}; border-radius: 3px;"></div>
                </div>
                <span class="${isPeak ? 'text-white fw-bold' : 'text-secondary'} font-monospace" style="width: 45px; text-align: right;">${formatNumber(count)}</span>
            </div>
        `;
    });

    habitsBody.innerHTML = `
        <div class="p-2.5 rounded-3 border mb-3" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
            <div class="d-flex align-items-center gap-2 mb-1 text-info fw-semibold" style="font-size: 0.78rem;">
                <i class="fa-solid fa-bolt"></i> Tu Momento Favorito
            </div>
            <div class="text-white" style="font-size: 0.81rem;">
                Tu hora pico del día son las <strong>${h.peakHour}:00 hrs</strong> y tu día con mayor actividad musical es el <strong>${h.peakWeekday}</strong>.
            </div>
        </div>

        <div class="fw-bold text-white mb-2" style="font-size: 0.80rem;">Distribución por Día de la Semana</div>
        <div class="mb-3">${dayBarsHtml}</div>

        <div class="fw-bold text-white mb-2" style="font-size: 0.80rem;">Distribución por Hora del Día (0:00 - 23:00)</div>
        <div style="max-height: 220px; overflow-y: auto; padding-right: 4px;">${hourlyBarsHtml}</div>
    `;
}

// ----------------------------------------------------
// 3. SECCIÓN DE ARTISTAS OLVIDADOS
// ----------------------------------------------------
async function openForgottenModal() {
    const modalEl = document.getElementById('forgottenModal');
    if (!modalEl) return;
    const forgottenBody = document.getElementById('forgotten-body');
    if (!forgottenBody) return;
    forgottenBody.innerHTML = '<div class="text-center py-4 text-secondary"><span class="spinner-border spinner-border-sm text-warning me-2"></span>Buscando artistas olvidados...</div>';
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const insights = await loadInsightsData();
    const list = insights?.forgottenArtists || [];

    if (list.length === 0) {
        forgottenBody.innerHTML = '<div class="text-secondary text-center py-3">¡No tienes artistas olvidados! Sigues escuchando tu biblioteca activamente.</div>';
        return;
    }

    forgottenBody.innerHTML = `
        <div class="text-secondary mb-2" style="font-size: 0.76rem;">
            Artistas que escuchabas intensamente en el pasado y no has reproducido en más de 1 año:
        </div>
        <div id="forgotten-items-container" style="max-height: 380px; overflow-y: auto; padding-right: 2px;"></div>
    `;

    const container = document.getElementById('forgotten-items-container');
    list.forEach((art, idx) => {
        const lastDate = art.last ? new Date(art.last).toLocaleDateString([], { month: 'short', year: 'numeric' }) : 'Antiguo';
        const spSearch = `https://open.spotify.com/search/${encodeURIComponent(art.name)}`;
        const row = document.createElement('div');
        row.className = 'card-uniform mb-1';
        row.style.minHeight = '44px';
        row.style.padding = '5px 8px';
        row.innerHTML = `
            <span class="card-rank text-muted">#${idx + 1}</span>
            <div class="overflow-hidden flex-grow-1">
                <div class="fw-bold text-truncate text-white" style="font-size: 0.81rem;">${art.name}</div>
                <small class="text-secondary d-block text-truncate" style="font-size: 0.69rem;"><i class="fa-regular fa-clock me-1"></i>Última vez: ${lastDate} • Top: ${art.topTrack}</small>
            </div>
            <span class="badge-scrobble"><i class="fa-solid fa-headphones"></i>${formatNumber(art.plays)}</span>
            <a href="${spSearch}" target="_blank" rel="noopener noreferrer" class="btn-card-action" title="Volver a escuchar">
                <i class="fa-brands fa-spotify"></i>
            </a>
        `;
        row.addEventListener('click', () => {
            showItemStats('artist', art.name, '');
        });
        const spLink = row.querySelector('.btn-card-action');
        if (spLink) spLink.addEventListener('click', (e) => e.stopPropagation());
        container.appendChild(row);
    });
}

// ----------------------------------------------------
// 4. COMPARADOR MUSICAL ("VERSUS")
// ----------------------------------------------------
async function openVersusModal() {
    const modalEl = document.getElementById('versusModal');
    if (!modalEl) return;
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const db = await getActiveDatabase();
    if (!db || !db.artistsLookup) return;

    const selectA = document.getElementById('versus-select-a');
    const selectB = document.getElementById('versus-select-b');
    if (!selectA || !selectB) return;

    const allArtists = Object.values(db.artistsLookup).sort((a, b) => b.plays - a.plays).slice(0, 150);

    selectA.innerHTML = '';
    selectB.innerHTML = '';

    allArtists.forEach((a, i) => {
        const optA = document.createElement('option');
        optA.value = a.name;
        optA.textContent = `#${i + 1} ${a.name} (${formatNumber(a.plays)})`;
        selectA.appendChild(optA);

        const optB = document.createElement('option');
        optB.value = a.name;
        optB.textContent = `#${i + 1} ${a.name} (${formatNumber(a.plays)})`;
        selectB.appendChild(optB);
    });

    if (allArtists.length > 0) selectA.value = allArtists[0].name;
    if (allArtists.length > 1) selectB.value = allArtists[1].name;

    selectA.onchange = () => updateVersusResults(db);
    selectB.onchange = () => updateVersusResults(db);

    updateVersusResults(db);
}

function updateVersusResults(db) {
    const nameA = document.getElementById('versus-select-a')?.value;
    const nameB = document.getElementById('versus-select-b')?.value;
    const resultsContainer = document.getElementById('versus-comparison-results');
    if (!resultsContainer) return;

    const artMap = db.artistsLookup || {};
    const keyA = normalizeKey(nameA);
    const keyB = normalizeKey(nameB);

    const artA = artMap[keyA] || Object.values(artMap).find(a => normalizeKey(a.name) === keyA);
    const artB = artMap[keyB] || Object.values(artMap).find(a => normalizeKey(a.name) === keyB);

    if (!artA || !artB) return;

    const playsA = artA.plays || 0;
    const playsB = artB.plays || 0;
    const hoursA = (artA.ms ? (artA.ms / 3600000).toFixed(1) : (playsA * 3.5 / 60).toFixed(1));
    const hoursB = (artB.ms ? (artB.ms / 3600000).toFixed(1) : (playsB * 3.5 / 60).toFixed(1));
    const topSongA = artA.tracks?.[0]?.name || 'N/A';
    const topSongB = artB.tracks?.[0]?.name || 'N/A';

    const totalPlays = playsA + playsB || 1;
    const pctA = Math.round((playsA / totalPlays) * 100);
    const pctB = 100 - pctA;

    const winner = playsA >= playsB ? 'A' : 'B';

    resultsContainer.innerHTML = `
        <div class="p-2.5 rounded-3 border mb-3" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <div class="text-start" style="width: 45%;">
                    <div class="fw-bold text-truncate text-white" style="font-size: 0.88rem;">
                        ${winner === 'A' ? '<i class="fa-solid fa-crown text-warning me-1"></i>' : ''}${artA.name}
                    </div>
                    <small class="text-secondary">${pctA}% cuota</small>
                </div>
                <div class="text-center text-muted fw-bold" style="font-size: 0.76rem;">VS</div>
                <div class="text-end" style="width: 45%;">
                    <div class="fw-bold text-truncate text-white" style="font-size: 0.88rem;">
                        ${winner === 'B' ? '<i class="fa-solid fa-crown text-warning me-1"></i>' : ''}${artB.name}
                    </div>
                    <small class="text-secondary">${pctB}% cuota</small>
                </div>
            </div>

            <!-- Comparison Bar -->
            <div class="d-flex rounded overflow-hidden mb-2" style="height: 8px; background-color: #272733;">
                <div style="width: ${pctA}%; background: linear-gradient(90deg, #a855f7, #c084fc);"></div>
                <div style="width: ${pctB}%; background: linear-gradient(90deg, #06b6d4, #22d3ee);"></div>
            </div>
        </div>

        <!-- Comparative Metrics -->
        <div class="d-flex flex-column gap-2" style="font-size: 0.78rem;">
            <div class="d-flex justify-content-between border-bottom pb-1" style="border-color: var(--border-subtle) !important;">
                <span class="fw-bold text-white">${formatNumber(playsA)}</span>
                <span class="text-muted">Reproducciones</span>
                <span class="fw-bold text-white">${formatNumber(playsB)}</span>
            </div>
            <div class="d-flex justify-content-between border-bottom pb-1" style="border-color: var(--border-subtle) !important;">
                <span class="fw-bold text-white">${hoursA} h</span>
                <span class="text-muted">Horas Totales</span>
                <span class="fw-bold text-white">${hoursB} h</span>
            </div>
            <div class="d-flex justify-content-between border-bottom pb-1" style="border-color: var(--border-subtle) !important;">
                <span class="text-white text-truncate text-start" style="max-width: 40%;" title="${topSongA}">${topSongA}</span>
                <span class="text-muted text-center" style="min-width: 80px;">Canción Top</span>
                <span class="text-white text-truncate text-end" style="max-width: 40%;" title="${topSongB}">${topSongB}</span>
            </div>
        </div>
    `;
}

// ----------------------------------------------------
// 5. RÉCORDS Y LOGROS PERSONALES
// ----------------------------------------------------
async function openRecordsModal() {
    const recordsBody = document.getElementById('records-body');
    if (!recordsBody) return;
    recordsBody.innerHTML = '<div class="text-center py-4 text-secondary"><span class="spinner-border spinner-border-sm text-warning me-2"></span>Calculando tus récords...</div>';
    const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('recordsModal'));
    modal.show();

    const insights = await loadInsightsData();
    const rec = insights?.records;
    if (!rec) {
        recordsBody.innerHTML = '<div class="text-secondary text-center py-3">No hay datos de récords disponibles.</div>';
        return;
    }

    const topDayDate = rec.topDay?.date ? new Date(rec.topDay.date + 'T12:00:00Z').toLocaleDateString([], { day: '2-digit', month: 'long', year: 'numeric' }) : 'N/A';
    const marathonDate = rec.marathonArtist?.date ? new Date(rec.marathonArtist.date + 'T12:00:00Z').toLocaleDateString([], { day: '2-digit', month: 'long', year: 'numeric' }) : 'N/A';

    let topDaysHtml = '';
    (rec.topDaysList || []).forEach((d, i) => {
        const fDate = new Date(d.date + 'T12:00:00Z').toLocaleDateString([], { day: '2-digit', month: 'short', year: 'numeric' });
        topDaysHtml += `
            <div class="d-flex justify-content-between py-1 border-bottom" style="border-color: var(--border-subtle) !important; font-size: 0.74rem;">
                <span class="text-white">#${i + 1} ${fDate}</span>
                <span class="badge-scrobble">${d.count} streams</span>
            </div>
        `;
    });

    recordsBody.innerHTML = `
        <div class="row g-2 mb-3">
            <div class="col-12">
                <div class="p-3 rounded-3 border" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
                    <div class="d-flex align-items-center gap-2 mb-1 text-warning fw-semibold" style="font-size: 0.76rem;">
                        <i class="fa-solid fa-trophy"></i> Día Récord Histórico
                    </div>
                    <div class="display-6 fw-bold text-white mb-0" style="font-size: 1.5rem;">${rec.topDay.count} <span style="font-size: 0.82rem;" class="fw-normal text-secondary">canciones</span></div>
                    <div class="text-secondary" style="font-size: 0.76rem;">El <strong>${topDayDate}</strong> fue el día con más música en toda tu vida registrada.</div>
                </div>
            </div>

            <div class="col-12">
                <div class="p-3 rounded-3 border" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
                    <div class="d-flex align-items-center gap-2 mb-1 text-info fw-semibold" style="font-size: 0.76rem;">
                        <i class="fa-solid fa-fire"></i> Artista Más Maratoneado
                    </div>
                    <div class="h6 fw-bold text-white mb-0">${rec.marathonArtist.artist} (${rec.marathonArtist.count} reproducciones)</div>
                    <div class="text-secondary" style="font-size: 0.76rem;">Escuchado intensamente en una sola jornada el <strong>${marathonDate}</strong>.</div>
                </div>
            </div>

            <div class="col-6">
                <div class="p-2.5 rounded-3 border" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
                    <div class="text-muted" style="font-size: 0.68rem;">Días con Música</div>
                    <div class="fw-bold text-white mb-0" style="font-size: 0.88rem;">${formatNumber(rec.totalDaysActive)} días</div>
                </div>
            </div>

            <div class="col-6">
                <div class="p-2.5 rounded-3 border" style="background-color: var(--bg-surface-hover); border-color: var(--border-subtle) !important;">
                    <div class="text-muted" style="font-size: 0.68rem;">Promedio Diario</div>
                    <div class="fw-bold text-white mb-0" style="font-size: 0.88rem;">~${rec.avgPlaysPerDay} canciones/día</div>
                </div>
            </div>
        </div>

        <div class="fw-bold text-white mb-2" style="font-size: 0.80rem;">Top 5 Días con Más Escuchas</div>
        <div>${topDaysHtml}</div>
    `;
}

// ----------------------------------------------------
// 5. SALA DE TROFEOS, HITOS (+100 STREAMS) & GAMIFICACIÓN
// ----------------------------------------------------
const MILESTONE_STORAGE_KEY = 'spoti_artist_milestones';
let hasCheckedMilestonesThisSession = false;

function getStoredArtistMilestones() {
    try {
        const raw = localStorage.getItem(MILESTONE_STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
}

function saveStoredArtistMilestones(milestones) {
    try {
        localStorage.setItem(MILESTONE_STORAGE_KEY, JSON.stringify(milestones));
    } catch (e) {}
}

async function checkArtistMilestones(activeDb) {
    if (!activeDb || !activeDb.artistsLookup) return;
    if (hasCheckedMilestonesThisSession) return;
    hasCheckedMilestonesThisSession = true;

    let stored = getStoredArtistMilestones();
    const isFirstRun = stored === null;
    if (!stored) stored = {};

    const allArtists = Object.values(activeDb.artistsLookup);
    const newCelebrations = [];

    allArtists.forEach(art => {
        let totalPlays = art.plays || 0;
        if (currentSource === 'unified' && lastFmRecentDelta.length > 0) {
            const normA = normalizeKey(art.name);
            const deltaCount = lastFmRecentDelta.filter(t => {
                const tArt = normalizeKey(t.artist ? (t.artist['#text'] || t.artist.name || '') : '');
                return tArt === normA || tArt.includes(normA) || normA.includes(tArt);
            }).length;
            totalPlays += deltaCount;
        }

        if (totalPlays >= 100) {
            const currentMilestone = Math.floor(totalPlays / 100) * 100;
            const normKey = normalizeKey(art.name);
            const prevMilestone = stored[normKey] || 0;

            if (currentMilestone > prevMilestone) {
                stored[normKey] = currentMilestone;
                if (!isFirstRun) {
                    newCelebrations.push({
                        name: art.name,
                        milestone: currentMilestone,
                        totalPlays: totalPlays
                    });
                }
            }
        }
    });

    saveStoredArtistMilestones(stored);

    if (newCelebrations.length > 0) {
        newCelebrations.sort((a, b) => b.milestone - a.milestone);
        const topHito = newCelebrations[0];

        sendPushMilestoneNotification(topHito.name, topHito.milestone);

        setTimeout(() => {
            showArtistMilestoneCelebration(topHito);
        }, 800);
    }
}

async function toggleMilestonePushNotifications() {
    if (!('Notification' in window)) {
        alert('Tu navegador no admite notificaciones web.');
        return;
    }

    if (Notification.permission === 'granted') {
        alert('¡Las notificaciones push para hitos ya están activas en este dispositivo!');
        updatePushButtonsUI();
        return;
    }

    try {
        const permission = await Notification.requestPermission();
        if (permission === 'granted') {
            sendPushMilestoneNotification('Notificaciones Activadas', '100');
            updatePushButtonsUI();
        } else {
            alert('Has denegado o cancelado el permiso de notificaciones.');
            updatePushButtonsUI();
        }
    } catch (err) {
        console.error('Error solicitando permisos de notificación:', err);
    }
}

function updatePushButtonsUI() {
    const isGranted = 'Notification' in window && Notification.permission === 'granted';
    const btnToggle = document.getElementById('btn-toggle-milestone-push');
    const pushPrompt = document.getElementById('milestone-push-prompt');

    if (btnToggle) {
        if (isGranted) {
            btnToggle.classList.remove('btn-outline-warning');
            btnToggle.classList.add('btn-warning');
            btnToggle.innerHTML = '<i class="fa-solid fa-check me-1"></i> Alertas Activas';
        } else {
            btnToggle.classList.add('btn-outline-warning');
            btnToggle.classList.remove('btn-warning');
            btnToggle.innerHTML = 'Activar Alertas';
        }
    }

    if (pushPrompt) {
        if (isGranted) {
            pushPrompt.classList.add('d-none');
        } else {
            pushPrompt.classList.remove('d-none');
        }
    }
}

function sendPushMilestoneNotification(artistName, milestone) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;

    const title = `🎉 ¡Hito Alcanzado en Spotify Tracker!`;
    const options = {
        body: `¡${artistName} acaba de superar las ${milestone} reproducciones en tu biblioteca!`,
        icon: '/logo.png',
        badge: '/logo.png',
        tag: `milestone-${normalizeKey(artistName)}-${milestone}`,
        renotify: true
    };

    if ('serviceWorker' in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.ready.then(reg => {
            reg.showNotification(title, options);
        }).catch(() => {
            new Notification(title, options);
        });
    } else {
        new Notification(title, options);
    }
}

async function showArtistMilestoneCelebration(data) {
    const { name, milestone } = data;
    const modalEl = document.getElementById('artistMilestoneModal');
    if (!modalEl) return;

    const nameEl = document.getElementById('milestone-artist-name');
    const countEl = document.getElementById('milestone-plays-count');
    const badgeEl = document.getElementById('milestone-badge-pill');
    const congratsEl = document.getElementById('milestone-congrats-text');
    const imgEl = document.getElementById('milestone-artist-img');
    const viewStatsBtn = document.getElementById('btn-milestone-view-stats');

    if (nameEl) nameEl.textContent = name;
    if (countEl) countEl.textContent = formatNumber(milestone);
    if (badgeEl) badgeEl.textContent = `+${milestone}`;

    if (congratsEl) {
        if (milestone >= 1000) {
            congratsEl.innerHTML = `<strong>¡Hito Legendario!</strong> ${name} ha sobrepasado las <strong>${formatNumber(milestone)} reproducciones</strong>. Es uno de los pilares de tu historia musical.`;
        } else if (milestone >= 500) {
            congratsEl.innerHTML = `<strong>¡Medio Millar de Escuchas!</strong> Superar los <strong>${milestone} streams</strong> sitúa a ${name} en el podio más alto de tu biblioteca.`;
        } else if (milestone >= 200) {
            congratsEl.innerHTML = `<strong>¡Doble Centenar!</strong> ${name} acumula más de <strong>${milestone} streams</strong> demostrando una fidelidad continua en tus listas.`;
        } else {
            congratsEl.innerHTML = `<strong>¡Bienvenido al Club de los 100!</strong> ${name} acaba de superar sus primeras <strong>100 reproducciones</strong> oficiales en tu cuenta.`;
        }
    }

    if (imgEl) {
        imgEl.src = '/logo.png';
        const artKey = `artist::${normalizeKey(name)}::`;
        if (artCache[artKey]) {
            imgEl.src = artCache[artKey];
        } else {
            resolveSpotifyArtwork(name, '', 'artist', 'milestone-artist-img');
        }
    }

    if (viewStatsBtn) {
        viewStatsBtn.onclick = () => {
            const mInstance = bootstrap.Modal.getInstance(modalEl);
            if (mInstance) mInstance.hide();
            showItemStats('artist', name, '');
        };
    }

    updatePushButtonsUI();

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    if (typeof confetti === 'function') {
        confetti({
            particleCount: 90,
            spread: 80,
            origin: { y: 0.6 }
        });
        setTimeout(() => {
            confetti({
                particleCount: 50,
                angle: 60,
                spread: 60,
                origin: { x: 0.1, y: 0.7 }
            });
            confetti({
                particleCount: 50,
                angle: 120,
                spread: 60,
                origin: { x: 0.9, y: 0.7 }
            });
        }, 280);
    }
}

async function openTrophiesModal() {
    const modalEl = document.getElementById('trophiesModal');
    if (!modalEl) return;

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    updatePushButtonsUI();

    const db = await getActiveDatabase();
    if (!db || !db.artistsLookup) return;

    renderTrophiesMilestonesTab(db);
    renderTrophiesBadgesTab(db);
}

function renderTrophiesMilestonesTab(db) {
    const nearContainer = document.getElementById('near-milestones-container');
    const achievedContainer = document.getElementById('achieved-milestones-container');
    const countLabel = document.getElementById('milestones-count-label');

    if (!nearContainer || !achievedContainer) return;

    const allArtists = Object.values(db.artistsLookup || {}).map(art => {
        let totalPlays = art.plays || 0;
        if (currentSource === 'unified' && lastFmRecentDelta.length > 0) {
            const normA = normalizeKey(art.name);
            const deltaCount = lastFmRecentDelta.filter(t => {
                const tArt = normalizeKey(t.artist ? (t.artist['#text'] || t.artist.name || '') : '');
                return tArt === normA || tArt.includes(normA) || normA.includes(tArt);
            }).length;
            totalPlays += deltaCount;
        }
        return {
            ...art,
            effectivePlays: totalPlays
        };
    });

    // 1. Artistas cerca de su próximo centenar (a falta de 1 a 25 reproducciones)
    const nearList = allArtists
        .filter(a => {
            const r = a.effectivePlays % 100;
            return (a.effectivePlays >= 75 && r >= 75 && r < 100);
        })
        .map(a => {
            const r = a.effectivePlays % 100;
            const nextMilestone = (Math.floor(a.effectivePlays / 100) + 1) * 100;
            const remaining = nextMilestone - a.effectivePlays;
            return {
                ...a,
                nextMilestone,
                remaining,
                progressPct: r
            };
        })
        .sort((a, b) => a.remaining - b.remaining)
        .slice(0, 6);

    if (nearList.length === 0) {
        nearContainer.innerHTML = `
            <div class="p-2.5 rounded text-center border border-secondary border-opacity-10 text-secondary" style="background: rgba(255,255,255,0.02); font-size: 0.74rem;">
                No hay artistas a menos de 25 canciones de un hito en este momento. ¡Sigue escuchando música!
            </div>
        `;
    } else {
        nearContainer.innerHTML = nearList.map(a => {
            const safeName = a.name.replace(/'/g, "\\'");
            const artKey = `artist::${normalizeKey(a.name)}::`;
            const cover = artCache[artKey] || '/logo.png';
            const imgId = `near-art-img-${Math.abs(normalizeKey(a.name).split('').reduce((acc, c) => acc + c.charCodeAt(0), 0))}`;
            return `
                <div class="card-uniform p-2" onclick="showItemStats('artist', '${safeName}', '')" style="cursor: pointer; min-height: 48px;">
                    <img id="${imgId}" src="${cover}" class="rounded-circle flex-shrink-0" style="width: 38px; height: 38px; object-fit: cover;" onerror="safeAvatarError(this)">
                    <div class="flex-grow-1 overflow-hidden">
                        <div class="d-flex align-items-center justify-content-between mb-0.5">
                            <span class="fw-bold text-white text-truncate" style="font-size: 0.8rem;">${a.name}</span>
                            <span class="badge border border-warning border-opacity-30 text-warning" style="background: rgba(234, 179, 8, 0.12); font-size: 0.68rem; padding: 1px 6px;">
                                ¡Faltan ${a.remaining}!
                            </span>
                        </div>
                        <div class="progress" style="height: 5px; background: rgba(255,255,255,0.06); border-radius: 3px;">
                            <div class="progress-bar" style="width: ${a.progressPct}%; background: linear-gradient(90deg, #f59e0b, #eab308);"></div>
                        </div>
                        <div class="d-flex justify-content-between text-secondary mt-0.5" style="font-size: 0.64rem;">
                            <span>${a.effectivePlays} escuchas</span>
                            <span>Meta: ${a.nextMilestone}</span>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        nearList.forEach(a => {
            const artKey = `artist::${normalizeKey(a.name)}::`;
            if (!artCache[artKey]) {
                const imgId = `near-art-img-${Math.abs(normalizeKey(a.name).split('').reduce((acc, c) => acc + c.charCodeAt(0), 0))}`;
                resolveSpotifyArtwork(a.name, '', 'artist', imgId);
            }
        });
    }

    // 2. Club de los +100 Streams
    const achieved = allArtists.filter(a => a.effectivePlays >= 100).sort((a, b) => b.effectivePlays - a.effectivePlays);
    if (countLabel) countLabel.textContent = `${achieved.length} artistas en el club`;

    if (achieved.length === 0) {
        achievedContainer.innerHTML = `
            <div class="text-center py-4 text-secondary" style="font-size: 0.78rem;">
                Aún no tienes artistas con 100 o más reproducciones registradas.
            </div>
        `;
    } else {
        achievedContainer.innerHTML = achieved.map((a, idx) => {
            const safeName = a.name.replace(/'/g, "\\'");
            const milestone = Math.floor(a.effectivePlays / 100) * 100;
            const artKey = `artist::${normalizeKey(a.name)}::`;
            const cover = artCache[artKey] || '/logo.png';
            const imgId = `achieved-art-img-${idx}`;
            return `
                <div class="card-uniform p-1.5 px-2.5" style="min-height: 44px;">
                    <span class="card-rank text-muted" style="width: 24px;">#${idx + 1}</span>
                    <img id="${imgId}" src="${cover}" class="rounded-circle flex-shrink-0" style="width: 34px; height: 34px; object-fit: cover;" onerror="safeAvatarError(this)">
                    <div class="overflow-hidden flex-grow-1 cursor-pointer" onclick="showItemStats('artist', '${safeName}', '')" title="Ver estadísticas">
                        <div class="fw-bold text-white text-truncate" style="font-size: 0.78rem;">${a.name}</div>
                        <small class="text-secondary" style="font-size: 0.68rem;">${formatNumber(a.effectivePlays)} reproducciones totales</small>
                    </div>
                    <span class="badge border border-warning border-opacity-30 text-warning px-2 py-1 flex-shrink-0" style="background: rgba(234, 179, 8, 0.12); font-size: 0.7rem;">
                        +${formatNumber(milestone)}
                    </span>
                    <button type="button" class="btn btn-sm btn-outline-secondary border-0 text-warning px-2 py-1 flex-shrink-0" onclick="showArtistMilestoneCelebration({ name: '${safeName}', milestone: ${milestone}, totalPlays: ${a.effectivePlays} })" title="Revivir celebración con confeti" style="font-size: 0.75rem;">
                        <i class="fa-solid fa-wand-magic-sparkles"></i>
                    </button>
                </div>
            `;
        }).join('');

        achieved.slice(0, 30).forEach((a, idx) => {
            const artKey = `artist::${normalizeKey(a.name)}::`;
            if (!artCache[artKey]) {
                resolveSpotifyArtwork(a.name, '', 'artist', `achieved-art-img-${idx}`);
            }
        });
    }
}

async function renderTrophiesBadgesTab(db) {
    const container = document.getElementById('badges-container');
    if (!container) return;

    container.innerHTML = '<div class="text-center py-4 text-secondary col-12"><span class="spinner-border spinner-border-sm text-info me-2"></span>Calculando tus medallas...</div>';

    const insights = await loadInsightsData();
    const rec = insights?.records || {};
    const habits = insights?.habits || {};

    const allArtists = Object.values(db.artistsLookup || {});
    const allTracks = Object.values(db.tracksLookup || {});

    const totalDistinctArtists = allArtists.length;
    const totalDistinctTracks = allTracks.length;
    const topArtistPlays = allArtists.length > 0 ? Math.max(...allArtists.map(a => a.plays || 0)) : 0;
    const topTrackPlays = allTracks.length > 0 ? Math.max(...allTracks.map(t => t.plays || 0)) : 0;
    const artistsOver100Count = allArtists.filter(a => (a.plays || 0) >= 100).length;
    const topDayCount = rec.topDay?.count || 0;
    const activeDays = rec.totalDaysActive || 0;

    const hoursMap = habits.hours || {};
    const totalHourStreams = Object.values(hoursMap).reduce((a, b) => a + b, 0) || 1;
    const nightStreams = [0, 1, 2, 3, 4, 5].reduce((sum, h) => sum + (hoursMap[String(h)] || 0), 0);
    const nightPct = Math.round((nightStreams / totalHourStreams) * 100);

    const morningStreams = [6, 7, 8, 9, 10].reduce((sum, h) => sum + (hoursMap[String(h)] || 0), 0);
    const morningPct = Math.round((morningStreams / totalHourStreams) * 100);

    const has2019or2020 = Boolean(db.yearlyTops?.['2019'] || db.yearlyTops?.['2020']);

    const bestStreakNow = getStreakInfo().best;
    const streakBadges = STREAK_MEDALS.map(n => ({
        icon: 'fa-solid fa-fire text-danger',
        title: `Racha de ${n} días`,
        desc: `Mantén ${n} días seguidos con actividad en la app`,
        achieved: bestStreakNow >= n,
        progress: `${Math.min(bestStreakNow, n)} / ${n} días`,
        pct: Math.min(100, Math.round((bestStreakNow / n) * 100))
    }));

    const badges = [
        {
            icon: 'fa-solid fa-moon text-info',
            title: 'Búho Nocturno',
            desc: 'Más del 15% de tus escuchas son de madrugada (12am a 6am)',
            achieved: nightPct >= 15,
            progress: `${nightPct}% / 15%`,
            pct: Math.min(100, Math.round((nightPct / 15) * 100))
        },
        {
            icon: 'fa-solid fa-sun text-warning',
            title: 'Madrugador Sonoro',
            desc: 'Más del 15% de tus escuchas ocurren en la mañana (6am a 11am)',
            achieved: morningPct >= 15,
            progress: `${morningPct}% / 15%`,
            pct: Math.min(100, Math.round((morningPct / 15) * 100))
        },
        {
            icon: 'fa-solid fa-crown text-warning',
            title: 'Devoción Absoluta',
            desc: 'Superar 1,000 reproducciones con un mismo artista',
            achieved: topArtistPlays >= 1000,
            progress: `${formatNumber(topArtistPlays)} / 1,000`,
            pct: Math.min(100, Math.round((topArtistPlays / 1000) * 100))
        },
        {
            icon: 'fa-solid fa-certificate text-success',
            title: 'Club Centenario',
            desc: 'Tener al menos 10 artistas con +100 reproducciones',
            achieved: artistsOver100Count >= 10,
            progress: `${artistsOver100Count} / 10 artistas`,
            pct: Math.min(100, Math.round((artistsOver100Count / 10) * 100))
        },
        {
            icon: 'fa-solid fa-compass text-primary',
            title: 'Arqueólogo Musical',
            desc: 'Tener música y escuchas registradas desde 2019 o 2020',
            achieved: has2019or2020,
            progress: has2019or2020 ? 'Registros de 2019/2020' : 'Solo reciente',
            pct: has2019or2020 ? 100 : 25
        },
        {
            icon: 'fa-solid fa-person-running text-danger',
            title: 'Maratonista Sonoro',
            desc: 'Escuchar más de 100 canciones en un solo día',
            achieved: topDayCount >= 100,
            progress: `${topDayCount} / 100 canciones`,
            pct: Math.min(100, Math.round((topDayCount / 100) * 100))
        },
        {
            icon: 'fa-solid fa-compass-drafting text-info',
            title: 'Explorador Compulsivo',
            desc: 'Haber descubierto más de 500 artistas distintos',
            achieved: totalDistinctArtists >= 500,
            progress: `${formatNumber(totalDistinctArtists)} / 500 artistas`,
            pct: Math.min(100, Math.round((totalDistinctArtists / 500) * 100))
        },
        {
            icon: 'fa-solid fa-compact-disc text-warning',
            title: 'Gran Fonoteca',
            desc: 'Más de 1,000 canciones únicas escuchadas',
            achieved: totalDistinctTracks >= 1000,
            progress: `${formatNumber(totalDistinctTracks)} / 1,000 temas`,
            pct: Math.min(100, Math.round((totalDistinctTracks / 1000) * 100))
        },
        {
            icon: 'fa-solid fa-repeat text-primary',
            title: 'Adicto al Bucle',
            desc: 'Repetir una misma canción más de 100 veces',
            achieved: topTrackPlays >= 100,
            progress: `${formatNumber(topTrackPlays)} / 100 reps`,
            pct: Math.min(100, Math.round((topTrackPlays / 100) * 100))
        },
        {
            icon: 'fa-solid fa-bolt text-warning',
            title: 'Racha Legendaria',
            desc: 'Superar los 500 días con música activa en tu historia',
            achieved: activeDays >= 500,
            progress: `${formatNumber(activeDays)} / 500 días`,
            pct: Math.min(100, Math.round((activeDays / 500) * 100))
        }
    ];

    container.innerHTML = [...badges, ...streakBadges].map(b => `
        <div class="col-12 col-sm-6">
            <div class="p-2.5 rounded-3 border h-100 d-flex flex-column justify-content-between" style="background: ${b.achieved ? 'rgba(168, 85, 247, 0.08)' : 'rgba(255, 255, 255, 0.02)'}; border-color: ${b.achieved ? 'rgba(168, 85, 247, 0.35)' : 'rgba(255, 255, 255, 0.06)'} !important;">
                <div>
                    <div class="d-flex align-items-center justify-content-between mb-1.5">
                        <div class="d-flex align-items-center gap-2">
                            <i class="${b.icon} fs-5"></i>
                            <span class="fw-bold text-white" style="font-size: 0.82rem;">${b.title}</span>
                        </div>
                        <span class="badge ${b.achieved ? 'bg-success text-white' : 'bg-secondary bg-opacity-25 text-secondary'}" style="font-size: 0.64rem;">
                            ${b.achieved ? '✓ Desbloqueado' : 'En progreso'}
                        </span>
                    </div>
                    <p class="text-secondary mb-2" style="font-size: 0.72rem; line-height: 1.3;">${b.desc}</p>
                </div>
                <div>
                    <div class="progress mb-1" style="height: 5px; background: rgba(255,255,255,0.06); border-radius: 3px;">
                        <div class="progress-bar ${b.achieved ? 'bg-success' : 'bg-primary'}" style="width: ${b.pct}%;"></div>
                    </div>
                    <div class="d-flex justify-content-between text-muted" style="font-size: 0.65rem;">
                        <span>Progreso:</span>
                        <span class="${b.achieved ? 'text-success fw-semibold' : 'text-white'}">${b.progress}</span>
                    </div>
                </div>
            </div>
        </div>
    `).join('');
}

// ----------------------------------------------------
// CURADOR DE PLAYLISTS SEMESTRALES
// ----------------------------------------------------
const CURATOR_DRAFT_STORAGE_KEY = 'tunetracker_curator_draft_v1';
const CURATOR_DRAFTS_STORAGE_KEY = 'tunetracker_curator_drafts_v2';
const CURATOR_DRAFT_AUTOSAVE_KEY = 'tunetracker_curator_draft_autosave';

let curatorSelectedTracks = [];
let curatorBenchTracks = [];
let curatorUpcomingCandidates = [];
let curatorUpcomingCollapsed = false;
let curatorShowAllCandidates = false;
let curatorSavedPlaylists = [];
let curatorSavedPlaylistsLoaded = false;
let curatorActiveRegisteredPlaylistId = null;
let curatorDraftAutoSave = localStorage.getItem(CURATOR_DRAFT_AUTOSAVE_KEY) === 'true';
let curatorDraftDirty = false;
let curatorDraftSaving = false;
let curatorDraftSaveTimer = null;
let curatorDraftErrorMsg = '';
let curatorCurrentCycleInfo = {
    year: '',
    half: '',
    periodStr: 'Sin periodo seleccionado',
    cycleStart: ''
};

function mergeCuratorDraftMaps(mapA, mapB) {
    const merged = {};
    const addEntry = (draft) => {
        if (!draft || typeof draft !== 'object' || !draft.cycleKey) return;
        const existing = merged[draft.cycleKey];
        if (!existing) {
            merged[draft.cycleKey] = draft;
            return;
        }
        const newTime = Date.parse(draft.updatedAt || '') || 0;
        const oldTime = Date.parse(existing.updatedAt || '') || 0;
        if (newTime >= oldTime) {
            merged[draft.cycleKey] = draft;
        }
    };
    if (mapA && typeof mapA === 'object') Object.values(mapA).forEach(addEntry);
    if (mapB && typeof mapB === 'object') Object.values(mapB).forEach(addEntry);
    return merged;
}

function readLocalCuratorDrafts() {
    let map = {};
    try {
        const rawMap = localStorage.getItem(CURATOR_DRAFTS_STORAGE_KEY);
        if (rawMap) {
            const parsed = JSON.parse(rawMap);
            if (parsed && typeof parsed === 'object') map = parsed;
        }
    } catch {}
    // Migración automática desde borrador único legacy (v1)
    try {
        const rawLegacy = localStorage.getItem(CURATOR_DRAFT_STORAGE_KEY);
        if (rawLegacy) {
            const legacy = JSON.parse(rawLegacy);
            if (legacy && typeof legacy === 'object' && legacy.cycleKey) {
                map = mergeCuratorDraftMaps(map, { [legacy.cycleKey]: legacy });
            }
        }
    } catch {}
    return map;
}

function writeLocalCuratorDrafts(draftsMap) {
    try {
        if (!draftsMap || Object.keys(draftsMap).length === 0) {
            localStorage.removeItem(CURATOR_DRAFTS_STORAGE_KEY);
        } else {
            localStorage.setItem(CURATOR_DRAFTS_STORAGE_KEY, JSON.stringify(draftsMap));
        }
    } catch {}
}

function getAllSavedCuratorDrafts() {
    const st = getProfileState();
    let profileDrafts = (st?.curatorDrafts && typeof st.curatorDrafts === 'object') ? st.curatorDrafts : {};
    if (st?.curatorDraft && st.curatorDraft.cycleKey) {
        profileDrafts = mergeCuratorDraftMaps(profileDrafts, { [st.curatorDraft.cycleKey]: st.curatorDraft });
    }
    const localDrafts = readLocalCuratorDrafts();
    return mergeCuratorDraftMaps(profileDrafts, localDrafts);
}

function getSelectedCuratorCycleParts() {
    const raw = String(curatorCycleSelect?.value || '').trim();
    const match = /^(\d{4})-([12])$/.exec(raw);
    if (match) {
        return { year: match[1], half: match[2] };
    }
    return {
        year: String(curatorCurrentCycleInfo.year || ''),
        half: String(curatorCurrentCycleInfo.half || '')
    };
}

function setSelectedCuratorCycleParts(year, half) {
    if (!curatorCycleSelect || !year || !half) return;
    const key = `${year}-${half}`;
    if (!Array.from(curatorCycleSelect.options).some(o => o.value === key)) {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = `${year} · ${half === '1' ? '1ra Mitad' : '2da Mitad'}`;
        curatorCycleSelect.appendChild(opt);
    }
    curatorCycleSelect.value = key;
    syncCuratorCycleNavButtons();
}

function getCuratorPlaylistNameStorageKey(year = '', half = '') {
    const y = year || curatorCurrentCycleInfo.year || '';
    const h = half || curatorCurrentCycleInfo.half || '';
    return y && h ? `curator_playlist_name_${y}-${h}` : 'curator_playlist_name';
}

function readStoredCuratorPlaylistName(year = '', half = '') {
    const y = year || curatorCurrentCycleInfo.year || '';
    const h = half || curatorCurrentCycleInfo.half || '';
    if (!y || !h) return '';
    try {
        return (localStorage.getItem(getCuratorPlaylistNameStorageKey(y, h)) || '').trim();
    } catch {
        return '';
    }
}

function writeStoredCuratorPlaylistName(name, year = '', half = '') {
    const y = year || curatorCurrentCycleInfo.year || '';
    const h = half || curatorCurrentCycleInfo.half || '';
    if (!y || !h) return;
    try {
        const key = getCuratorPlaylistNameStorageKey(y, h);
        const trimmed = String(name || '').trim();
        if (trimmed) localStorage.setItem(key, trimmed);
        else localStorage.removeItem(key);
    } catch {}
}

function isAutoDefaultCuratorPlaylistName(name) {
    const trimmed = String(name || '').trim();
    if (!trimmed) return true;
    return trimmed === 'Mi Tracklist' || /^Top \d{4} - (1ra|2da) Mitad$/.test(trimmed);
}

function syncCuratorTargetStepperButtons() {
    if (!curatorTargetCount) return;
    const val = parseInt(curatorTargetCount.value, 10) || 25;
    if (curatorTargetMinus) curatorTargetMinus.disabled = val <= 5;
    if (curatorTargetPlus) curatorTargetPlus.disabled = val >= 50;
}

function getSavedCuratorDraft(year = '', half = '') {
    const sel = getSelectedCuratorCycleParts();
    const y = year || curatorCurrentCycleInfo.year || sel.year || '';
    const h = half || curatorCurrentCycleInfo.half || sel.half || '';
    if (!y || !h) return null;
    const cycleKey = `${y}-${h}`;
    const all = getAllSavedCuratorDrafts();
    return all[cycleKey] || null;
}

function updateCuratorDraftStatusUI() {
    const badgeEl = curatorDraftStatus || document.getElementById('curator-draft-status');
    const saveBtn = curatorBtnSaveDraft || document.getElementById('curator-btn-save-draft');
    const deleteBtn = curatorBtnDeleteDraft || document.getElementById('curator-btn-delete-draft');
    const molvaBtn = curatorBtnSaveCloud || document.getElementById('curator-btn-save-cloud');
    const molvaLabel = curatorBtnSaveCloudLabel || document.getElementById('curator-btn-save-cloud-label');
    const sel = getSelectedCuratorCycleParts();
    const year = curatorCurrentCycleInfo.year || sel.year || '';
    const half = curatorCurrentCycleInfo.half || sel.half || '';
    const savedDraft = getSavedCuratorDraft(year, half);
    const hasSavedEntry = Boolean(savedDraft);
    const hasSavedForCycle = Boolean(
        savedDraft &&
        Array.isArray(savedDraft.tracks) &&
        savedDraft.tracks.length > 0
    );
    const registeredList = getRegisteredPlaylistsForCycle(year, half);
    const activeRegistered = registeredList.find(r => r.id === curatorActiveRegisteredPlaylistId) || registeredList[0] || null;

    if (badgeEl) {
        badgeEl.classList.remove('is-saved', 'is-dirty', 'is-saving', 'is-neutral');
        if (curatorDraftSaving) {
            badgeEl.classList.add('is-saving');
            badgeEl.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Guardando...';
        } else if (curatorDraftErrorMsg) {
            badgeEl.classList.add('is-dirty');
            badgeEl.innerHTML = `<i class="fa-solid fa-triangle-exclamation"></i> ${curatorDraftErrorMsg}`;
        } else if (curatorDraftDirty) {
            badgeEl.classList.add('is-dirty');
            badgeEl.innerHTML = '<i class="fa-solid fa-circle-dot"></i> Cambios sin guardar';
        } else if (hasSavedForCycle) {
            badgeEl.classList.add('is-saved');
            badgeEl.innerHTML = '<i class="fa-solid fa-check"></i> Borrador guardado';
        } else if (activeRegistered) {
            badgeEl.classList.add('is-saved');
            badgeEl.innerHTML = '<i class="fa-solid fa-check"></i> En Molva';
        } else {
            badgeEl.classList.add('is-neutral');
            badgeEl.textContent = 'Sin borrador';
        }
    }

    if (molvaBtn) {
        const hasTracks = Array.isArray(curatorSelectedTracks) && curatorSelectedTracks.length > 0;
        molvaBtn.disabled = !hasTracks || isCloudSyncing;
        const isUpdatingExisting = Boolean(curatorActiveRegisteredPlaylistId);
        if (molvaLabel) {
            molvaLabel.textContent = isUpdatingExisting ? 'Actualizar en Molva' : 'Guardar en Molva';
        }
        molvaBtn.title = !hasTracks
            ? 'Agrega al menos una canción a Mi Tracklist para guardar en Molva'
            : (isUpdatingExisting ? 'Actualizar esta playlist en Molva (Supabase)' : 'Publicar este tracklist en Molva (Supabase)');
    }

    if (saveBtn) {
        saveBtn.disabled = curatorDraftSaving;
        if (curatorDraftDirty) {
            saveBtn.classList.add('btn-brand', 'text-white');
            saveBtn.classList.remove('btn-outline-secondary');
        } else if (hasSavedForCycle) {
            saveBtn.classList.remove('btn-brand', 'text-white');
            saveBtn.classList.add('btn-outline-secondary');
        } else {
            saveBtn.classList.add('btn-brand', 'text-white');
            saveBtn.classList.remove('btn-outline-secondary');
        }
    }

    if (deleteBtn) {
        deleteBtn.disabled = curatorDraftSaving;
        deleteBtn.classList.toggle('d-none', !hasSavedEntry);
    }
}

function getRegisteredPlaylistsForCycle(year = '', half = '') {
    const sel = getSelectedCuratorCycleParts();
    const y = year || curatorCurrentCycleInfo.year || sel.year || '';
    const h = half || curatorCurrentCycleInfo.half || sel.half || '';
    if (!y || !h || !Array.isArray(curatorSavedPlaylists)) return [];

    return curatorSavedPlaylists
        .filter(row =>
            row &&
            String(row.cycle_year || '') === String(y) &&
            String(row.cycle_half || '') === String(h)
        )
        .slice()
        .sort((a, b) => {
            const aDefault = a.id === 'default' ? 1 : 0;
            const bDefault = b.id === 'default' ? 1 : 0;
            if (aDefault !== bDefault) return aDefault - bDefault;
            const aTime = Date.parse(a.updated_at || '') || 0;
            const bTime = Date.parse(b.updated_at || '') || 0;
            return bTime - aTime;
        });
}

function getRegisteredPlaylistDisplayName(row) {
    if (!row) return '';
    return String(row.settings?.playlist_name || row.settings?.molva?.title || row.id || '').trim();
}

function applyRegisteredPlaylistRow(row, year, half) {
    if (!row) return false;
    curatorActiveRegisteredPlaylistId = row.id || null;

    const regName = getRegisteredPlaylistDisplayName(row);
    const fallbackName = year && half ? `Top ${year} - ${half === '1' ? '1ra Mitad' : '2da Mitad'}` : '';
    const resolvedName = regName || fallbackName;
    if (curatorPlaylistName && resolvedName) {
        curatorPlaylistName.value = resolvedName;
        writeStoredCuratorPlaylistName(resolvedName, year, half);
    }

    const regTarget = parseInt(row.target_count, 10) ||
        (Array.isArray(row.selected_tracks) && row.selected_tracks.length > 0 ? row.selected_tracks.length : 25);
    if (curatorTargetCount) {
        curatorTargetCount.value = Math.max(5, Math.min(50, regTarget));
        syncCuratorTargetStepperButtons();
    }

    curatorSelectedTracks = (Array.isArray(row.selected_tracks) ? row.selected_tracks : [])
        .map(t => ({
            name: t?.name || t?.title || '',
            artist: t?.artist || '',
            album: t?.album || '',
            uri: t?.uri || (t?.spotify_track_id ? `spotify:track:${t.spotify_track_id}` : ''),
            plays: Number(t?.plays) || 0,
            first: t?.first || '',
            notes: t?.notes || ''
        }))
        .filter(t => t.name && t.artist);

    curatorDraftDirty = false;
    curatorDraftErrorMsg = '';
    updateCuratorDraftStatusUI();
    return curatorSelectedTracks.length > 0 || Boolean(regName);
}

function applySavedOrRegisteredCycleState(year, half, preferredPlaylistId = '') {
    if (!year || !half) return false;
    const draft = getSavedCuratorDraft(year, half);
    const hasDraftTracks = Boolean(draft && Array.isArray(draft.tracks) && draft.tracks.length > 0);
    if (hasDraftTracks) {
        curatorActiveRegisteredPlaylistId = null;
        return applySavedDraftForCycle(year, half);
    }

    const registered = getRegisteredPlaylistsForCycle(year, half);
    if (registered.length > 0) {
        const chosen = (preferredPlaylistId && registered.find(r => r.id === preferredPlaylistId)) || registered[0];
        return applyRegisteredPlaylistRow(chosen, year, half);
    }

    curatorActiveRegisteredPlaylistId = null;
    if (draft) {
        return applySavedDraftForCycle(year, half);
    }

    curatorSelectedTracks = [];
    if (curatorTargetCount) {
        curatorTargetCount.value = 25;
        syncCuratorTargetStepperButtons();
    }
    if (curatorPlaylistName) {
        curatorPlaylistName.value = readStoredCuratorPlaylistName(year, half);
    }
    updateCuratorDefaultNameSuggestion(year, half);
    curatorDraftDirty = false;
    curatorDraftErrorMsg = '';
    updateCuratorDraftStatusUI();
    return false;
}

function applySavedDraftForCycle(year, half) {
    if (!year || !half) return false;
    const draft = getSavedCuratorDraft(year, half);
    if (!draft) {
        curatorDraftDirty = false;
        curatorDraftErrorMsg = '';
        updateCuratorDraftStatusUI();
        return false;
    }

    if (curatorPlaylistName) {
        if (typeof draft.playlistName === 'string' && draft.playlistName.trim()) {
            curatorPlaylistName.value = draft.playlistName.trim();
            writeStoredCuratorPlaylistName(curatorPlaylistName.value, year, half);
        } else {
            curatorPlaylistName.value = readStoredCuratorPlaylistName(year, half);
            updateCuratorDefaultNameSuggestion(year, half);
        }
    }
    if (curatorTargetCount && draft.targetCount) {
        curatorTargetCount.value = Math.max(5, Math.min(50, parseInt(draft.targetCount, 10) || 25));
        syncCuratorTargetStepperButtons();
    }
    if (curatorExcludePast && typeof draft.excludePast === 'boolean') {
        curatorExcludePast.checked = draft.excludePast;
    }

    curatorSelectedTracks = Array.isArray(draft.tracks) ? draft.tracks.map(t => ({ ...t })) : [];
    curatorDraftDirty = false;
    curatorDraftErrorMsg = '';
    updateCuratorDraftStatusUI();
    return curatorSelectedTracks.length > 0;
}

async function saveCuratorDraft({ silent = false } = {}) {
    const sel = getSelectedCuratorCycleParts();
    const year = curatorCurrentCycleInfo.year || sel.year || '';
    const half = curatorCurrentCycleInfo.half || sel.half || '';
    if (!year || !half) {
        if (!silent) alert('Selecciona primero un ciclo antes de guardar tu borrador.');
        return false;
    }
    if (curatorDraftSaving) return false;

    const cycleKey = `${year}-${half}`;
    const draft = {
        cycleKey,
        year: String(year),
        half: String(half),
        playlistName: (curatorPlaylistName?.value || '').trim(),
        targetCount: parseInt(curatorTargetCount?.value || '25', 10) || 25,
        excludePast: curatorExcludePast ? curatorExcludePast.checked : true,
        tracks: (curatorSelectedTracks || []).map(t => ({ ...t })),
        updatedAt: new Date().toISOString()
    };

    try {
        curatorDraftSaving = true;
        curatorDraftErrorMsg = '';
        updateCuratorDraftStatusUI();

        const nextDraftsMap = { ...getAllSavedCuratorDrafts(), [cycleKey]: draft };
        writeLocalCuratorDrafts(nextDraftsMap);

        const st = getProfileState();
        st.curatorDrafts = nextDraftsMap;
        delete st.curatorDraft;
        st.streamOverrides = getCustomStreamOverrides();
        localStorage.setItem(PROFILE_KEY, JSON.stringify(st));

        let syncedToSupabase = false;
        try {
            const apiRes = await fetch('/api/curator/drafts', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cycleKey, draft })
            });
            syncedToSupabase = Boolean(apiRes && apiRes.ok);
        } catch {}
        if (!syncedToSupabase) {
            syncedToSupabase = await pushProfileToCloud();
        }

        curatorDraftDirty = !syncedToSupabase;
        if (!syncedToSupabase) {
            curatorDraftErrorMsg = 'Guardado local (sin conexión)';
        }

        if (!silent && typeof showEngagementToast === 'function') {
            if (syncedToSupabase) {
                const count = draft.tracks.length;
                const desc = count > 0
                    ? `Se guardaron ${count} canciones en tu borrador (${year} · ${half === '1' ? '1ra' : '2da'} Mitad) sin afectar otros ciclos ni Molva.`
                    : `Borrador de ${year} · ${half === '1' ? '1ra' : '2da'} Mitad limpiado en Supabase.`;
                showEngagementToast('<i class="fa-regular fa-floppy-disk text-success"></i>', 'Borrador Guardado', desc);
            } else {
                showEngagementToast('<i class="fa-solid fa-triangle-exclamation text-warning"></i>', 'Guardado solo local', 'No se pudo sincronizar con Supabase en este momento.');
            }
        }
        renderCuratorCyclesOverview();
        return syncedToSupabase;
    } catch (e) {
        console.warn('Error guardando borrador del curador:', e);
        curatorDraftErrorMsg = 'Error al guardar';
        return false;
    } finally {
        curatorDraftSaving = false;
        updateCuratorDraftStatusUI();
    }
}

async function deleteCuratorDraft() {
    const sel = getSelectedCuratorCycleParts();
    const year = curatorCurrentCycleInfo.year || sel.year || '';
    const half = curatorCurrentCycleInfo.half || sel.half || '';
    if (!year || !half) return false;
    const cycleKey = `${year}-${half}`;
    const saved = getSavedCuratorDraft(year, half);
    if (!saved) return false;

    const halfLabel = half === '1' ? '1ra Mitad' : '2da Mitad';
    if (!confirm(`¿Eliminar permanentemente el borrador guardado de ${year} · ${halfLabel}?\n\nEsto no afecta Molva ni los demás semestres.`)) {
        return false;
    }

    try {
        curatorDraftSaving = true;
        curatorDraftErrorMsg = '';
        updateCuratorDraftStatusUI();

        const nextDraftsMap = { ...getAllSavedCuratorDrafts() };
        delete nextDraftsMap[cycleKey];
        writeLocalCuratorDrafts(nextDraftsMap);

        try {
            const rawLegacy = localStorage.getItem(CURATOR_DRAFT_STORAGE_KEY);
            if (rawLegacy) {
                const legacy = JSON.parse(rawLegacy);
                if (legacy?.cycleKey === cycleKey) {
                    localStorage.removeItem(CURATOR_DRAFT_STORAGE_KEY);
                }
            }
        } catch {}

        const st = getProfileState();
        st.curatorDrafts = nextDraftsMap;
        delete st.curatorDraft;
        st.streamOverrides = getCustomStreamOverrides();
        localStorage.setItem(PROFILE_KEY, JSON.stringify(st));

        let synced = false;
        try {
            const res = await fetch(`/api/curator/drafts/${encodeURIComponent(cycleKey)}`, { method: 'DELETE' });
            synced = Boolean(res && res.ok);
        } catch {}
        if (!synced) {
            synced = await pushProfileToCloud();
        }

        curatorSelectedTracks = [];
        curatorDraftDirty = false;
        curatorDraftErrorMsg = '';
        if (curatorPlaylistName) curatorPlaylistName.value = '';
        updateCuratorDefaultNameSuggestion();

        await loadCuratorCandidates(false, false);

        if (typeof showEngagementToast === 'function') {
            showEngagementToast('<i class="fa-regular fa-trash-can text-danger"></i>', 'Borrador Eliminado', `Se eliminó el borrador de ${year} · ${halfLabel}.`);
        }
        return true;
    } catch (e) {
        console.warn('Error eliminando borrador:', e);
        return false;
    } finally {
        curatorDraftSaving = false;
        updateCuratorDraftStatusUI();
    }
}

function markCuratorDraftChanged() {
    curatorDraftDirty = true;
    curatorDraftErrorMsg = '';
    updateCuratorDraftStatusUI();
    if (curatorDraftAutoSave) {
        clearTimeout(curatorDraftSaveTimer);
        curatorDraftSaveTimer = setTimeout(() => {
            saveCuratorDraft({ silent: true });
        }, 1000);
    }
}

async function loadUsedPlaylistTracksFromSupabase(force = false) {
    if (curatorSavedPlaylistsLoaded && !force) return curatorSavedPlaylists;
    let loadedViaApi = false;
    try {
        const apiRes = await fetch('/api/curator/state', { cache: 'no-store' });
        if (apiRes.ok) {
            const payload = await apiRes.json();
            if (payload?.ok) {
                curatorSavedPlaylists = Array.isArray(payload.playlists) ? payload.playlists : [];
                curatorSavedPlaylistsLoaded = true;
                loadedViaApi = true;

                if (payload.drafts && typeof payload.drafts === 'object' && Object.keys(payload.drafts).length > 0) {
                    const merged = mergeCuratorDraftMaps(getAllSavedCuratorDrafts(), payload.drafts);
                    writeLocalCuratorDrafts(merged);
                    const st = getProfileState();
                    st.curatorDrafts = merged;
                    delete st.curatorDraft;
                    try {
                        localStorage.setItem(PROFILE_KEY, JSON.stringify(st));
                    } catch {}
                }
            }
        }
    } catch {}

    if (!loadedViaApi) {
        try {
            const res = await fetch(`${SUPABASE_REST_URL}?select=id,cycle_year,cycle_half,target_count,selected_tracks,settings,updated_at`, {
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
                }
            });
            if (res.ok) {
                const rows = await res.json();
                curatorSavedPlaylists = Array.isArray(rows) ? rows : [];
                curatorSavedPlaylistsLoaded = true;
            }
        } catch (e) {
            console.warn('No se pudieron cargar playlists previas de Supabase:', e);
        }
    }

    return curatorSavedPlaylists;
}

function getUsedTracksFromSavedPlaylists(currentYear, currentHalf) {
    const usedByKey = new Map();
    const usedByUri = new Map();
    let checkedPlaylistsCount = 0;
    const currentCycleKey = currentYear && currentHalf ? `${currentYear}-${currentHalf}` : '';

    // 1. Playlists publicadas en Molva / spotitracker_curator
    (curatorSavedPlaylists || []).forEach(row => {
        if (!row || !Array.isArray(row.selected_tracks) || row.selected_tracks.length === 0) return;
        const isSameCycle = Boolean(
            currentYear &&
            currentHalf &&
            row.cycle_year &&
            row.cycle_half &&
            String(row.cycle_year) === String(currentYear) &&
            String(row.cycle_half) === String(currentHalf)
        );
        if (isSameCycle) return;

        checkedPlaylistsCount++;
        const playlistName = (row.settings?.playlist_name || row.id || 'Playlist').trim();
        const entry = { label: playlistName, type: 'molva' };

        row.selected_tracks.forEach(t => {
            if (!t) return;
            const tName = t.name || t.track || t.title || '';
            const tArtist = t.artist || t.artistName || '';
            const k = `${normalizeKey(tName)}:::${normalizeKey(tArtist)}`;
            if (tName && !usedByKey.has(k)) {
                usedByKey.set(k, entry);
            }
            const uri = t.uri || (t.spotify_track_id ? `spotify:track:${t.spotify_track_id}` : '');
            if (uri && !usedByUri.has(uri)) {
                usedByUri.set(uri, entry);
            }
        });
    });

    // 2. Borradores guardados de OTROS semestres (para no repetir canciones antes de publicar a Molva)
    const allDrafts = getAllSavedCuratorDrafts();
    Object.values(allDrafts).forEach(draft => {
        if (!draft || !draft.cycleKey || draft.cycleKey === currentCycleKey) return;
        if (!Array.isArray(draft.tracks) || draft.tracks.length === 0) return;
        const draftLabel = `${draft.year}-${draft.half}`;
        const entry = { label: draftLabel, type: 'draft' };

        draft.tracks.forEach(t => {
            if (!t) return;
            const tName = t.name || t.track || t.title || '';
            const tArtist = t.artist || t.artistName || '';
            const k = `${normalizeKey(tName)}:::${normalizeKey(tArtist)}`;
            if (tName && !usedByKey.has(k)) {
                usedByKey.set(k, entry);
            }
            const uri = t.uri || (t.spotify_track_id ? `spotify:track:${t.spotify_track_id}` : '');
            if (uri && !usedByUri.has(uri)) {
                usedByUri.set(uri, entry);
            }
        });
    });

    return { usedByKey, usedByUri, checkedPlaylistsCount };
}

function getUpcomingCuratorCycle(now = new Date()) {
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();

    if ((m === 11 && d >= 21) || m === 12) {
        return {
            year: String(y + 1),
            half: '1',
            start: new Date(y, 10, 21, 0, 0, 0, 0),
            end: new Date(y + 1, 4, 20, 23, 59, 59, 999)
        };
    }
    if (m < 5 || (m === 5 && d <= 20)) {
        return {
            year: String(y),
            half: '1',
            start: new Date(y - 1, 10, 21, 0, 0, 0, 0),
            end: new Date(y, 4, 20, 23, 59, 59, 999)
        };
    }
    return {
        year: String(y),
        half: '2',
        start: new Date(y, 4, 21, 0, 0, 0, 0),
        end: new Date(y, 10, 20, 23, 59, 59, 999)
    };
}

function isUpcomingCuratorCycle(year, half) {
    if (!year || !half) return false;
    const upcoming = getUpcomingCuratorCycle();
    return String(year) === upcoming.year && String(half) === upcoming.half;
}

function getCuratorCycleList() {
    const upcoming = getUpcomingCuratorCycle();
    const maxYear = parseInt(upcoming.year, 10);
    const list = [];
    for (let y = maxYear; y >= 2019; y--) {
        for (const h of ['2', '1']) {
            if (y === maxYear && Number(h) > Number(upcoming.half)) continue;
            const isNext = String(y) === upcoming.year && h === upcoming.half;
            list.push({
                year: String(y),
                half: h,
                key: `${y}-${h}`,
                label: `${y} · ${h === '1' ? '1ra Mitad' : '2da Mitad'}${isNext ? ' · Próxima' : ''}`,
                isUpcoming: isNext
            });
        }
    }
    return list;
}

function syncCuratorCycleNavButtons() {
    const cycles = getCuratorCycleList();
    const { year, half } = getSelectedCuratorCycleParts();
    const currentKey = year && half ? `${year}-${half}` : '';
    const idx = cycles.findIndex(c => c.key === currentKey);
    // Lista ordenada de más reciente (0) a más antiguo (length - 1)
    if (curatorCyclePrev) {
        curatorCyclePrev.disabled = idx === -1 || idx >= cycles.length - 1;
    }
    if (curatorCycleNext) {
        curatorCycleNext.disabled = idx <= 0;
    }
}

function syncCuratorCycleSelectors() {
    const currentKey = curatorCycleSelect?.value ||
        (curatorCurrentCycleInfo.year && curatorCurrentCycleInfo.half
            ? `${curatorCurrentCycleInfo.year}-${curatorCurrentCycleInfo.half}`
            : '');

    if (curatorCycleSelect) {
        const cycles = getCuratorCycleList();
        const existingValues = Array.from(curatorCycleSelect.options).map(o => o.value).filter(Boolean);
        const nextValues = cycles.map(c => c.key);
        const needsRebuild = existingValues.length !== nextValues.length ||
            existingValues.some((v, i) => v !== nextValues[i]);

        if (needsRebuild) {
            curatorCycleSelect.innerHTML = cycles.map(c =>
                `<option value="${c.key}">${c.label}</option>`
            ).join('');
        } else {
            cycles.forEach(c => {
                const opt = Array.from(curatorCycleSelect.options).find(o => o.value === c.key);
                if (opt && opt.textContent !== c.label) opt.textContent = c.label;
            });
        }

        if (currentKey && nextValues.includes(currentKey)) {
            curatorCycleSelect.value = currentKey;
        }
    }
    syncCuratorCycleNavButtons();
}

function stepCuratorCycle(direction) {
    const cycles = getCuratorCycleList();
    const { year, half } = getSelectedCuratorCycleParts();
    const currentKey = year && half ? `${year}-${half}` : '';
    const idx = cycles.findIndex(c => c.key === currentKey);
    if (idx === -1) return;
    // direction: -1 => más antiguo (idx + 1), +1 => más reciente (idx - 1)
    const nextIdx = direction < 0 ? idx + 1 : idx - 1;
    if (nextIdx < 0 || nextIdx >= cycles.length) return;
    const target = cycles[nextIdx];
    setSelectedCuratorCycleParts(target.year, target.half);
    handleCuratorCycleSelectorChange();
}

function applyCuratorTargetCountValue(rawValue, { clamp = true, markDirty = true } = {}) {
    if (!curatorTargetCount) return;
    let parsed = parseInt(rawValue, 10);
    if (!Number.isFinite(parsed)) {
        if (!clamp) return;
        parsed = 25;
    }
    if (clamp) {
        parsed = Math.max(5, Math.min(50, parsed));
        curatorTargetCount.value = String(parsed);
    }
    syncCuratorTargetStepperButtons();
    renderCuratorView();
    if (markDirty) {
        const { year, half } = getSelectedCuratorCycleParts();
        const effY = curatorCurrentCycleInfo.year || year || '';
        const effH = curatorCurrentCycleInfo.half || half || '';
        const savedDraft = getSavedCuratorDraft(effY, effH);
        const hasSaved = Boolean(effY && effH && savedDraft?.cycleKey === `${effY}-${effH}`);
        if (curatorSelectedTracks.length > 0 || hasSaved) {
            markCuratorDraftChanged();
        }
    }
}

async function openPlaylistCurator() {
    switchAppView('curator');
}
async function initCuratorSectionIfNeeded() {
    if (!window._curatorInitialized) {
        window._curatorInitialized = true;
        initCuratorEvents();
    }
    syncCuratorCycleSelectors();
    syncCuratorTargetStepperButtons();

    const autosaveToggle = curatorDraftAutosave || document.getElementById('curator-draft-autosave');
    if (autosaveToggle) {
        autosaveToggle.checked = curatorDraftAutoSave;
    }

    let { year, half } = getSelectedCuratorCycleParts();
    if (!year || !half) {
        const upcoming = getUpcomingCuratorCycle();
        year = upcoming.year;
        half = upcoming.half;
        setSelectedCuratorCycleParts(year, half);
        if (curatorPlaylistName) {
            curatorPlaylistName.value = readStoredCuratorPlaylistName(year, half);
        }
        updateCuratorDefaultNameSuggestion(year, half);
        await Promise.all([
            pullProfileFromCloud().catch(() => {}),
            loadUsedPlaylistTracksFromSupabase(),
            typeof fetchLastFmDelta === 'function' ? fetchLastFmDelta().catch(() => {}) : Promise.resolve()
        ]);
        const hasCycleState = applySavedOrRegisteredCycleState(year, half);
        await loadCuratorCandidates(false, hasCycleState);
    } else {
        if (curatorPlaylistName && !curatorPlaylistName.value) {
            curatorPlaylistName.value = readStoredCuratorPlaylistName(year, half);
            updateCuratorDefaultNameSuggestion(year, half);
        }
        loadUsedPlaylistTracksFromSupabase().then(() => {
            if (!curatorDraftDirty && curatorSelectedTracks.length === 0) {
                const hasCycleState = applySavedOrRegisteredCycleState(year, half, curatorActiveRegisteredPlaylistId || '');
                if (hasCycleState) {
                    loadCuratorCandidates(false, true);
                    return;
                }
            }
            renderCuratorView();
        }).catch(() => {});
        updateCuratorDraftStatusUI();
    }
}
window.openPlaylistCurator = openPlaylistCurator;
window.openPlaylistCuratorModal = openPlaylistCurator;

function updateCuratorDefaultNameSuggestion(yearOverride = '', halfOverride = '') {
    if (!curatorPlaylistName) return;
    const currentVal = (curatorPlaylistName.value || '').trim();
    const sel = getSelectedCuratorCycleParts();
    const year = yearOverride || sel.year || '';
    const half = halfOverride || sel.half || '';
    if (year && half) {
        const suggestion = `Top ${year} - ${half === '1' ? '1ra Mitad' : '2da Mitad'}`;
        if (isAutoDefaultCuratorPlaylistName(currentVal)) {
            curatorPlaylistName.value = suggestion;
            writeStoredCuratorPlaylistName(suggestion, year, half);
        }
    }
}

function handleCuratorCycleSelectorChange() {
    const { year: newYear, half: newHalf } = getSelectedCuratorCycleParts();
    const prevYear = curatorCurrentCycleInfo.year || '';
    const prevHalf = curatorCurrentCycleInfo.half || '';

    if (curatorDraftDirty && curatorSelectedTracks.length > 0 && prevYear && prevHalf && (newYear !== prevYear || newHalf !== prevHalf)) {
        if (!confirm('Tienes cambios sin guardar en tu borrador actual. ¿Deseas cambiar de etapa sin guardarlos?')) {
            setSelectedCuratorCycleParts(prevYear, prevHalf);
            return;
        }
    }

    syncCuratorCycleSelectors();
    curatorShowAllCandidates = false;
    curatorActiveRegisteredPlaylistId = null;
    const preserveSelected = applySavedOrRegisteredCycleState(newYear, newHalf);
    loadCuratorCandidates(false, preserveSelected);
}

function initCuratorEvents() {
    if (curatorPlaylistName) {
        curatorPlaylistName.addEventListener('input', () => {
            const sel = getSelectedCuratorCycleParts();
            const year = curatorCurrentCycleInfo.year || sel.year || '';
            const half = curatorCurrentCycleInfo.half || sel.half || '';
            writeStoredCuratorPlaylistName(curatorPlaylistName.value.trim(), year, half);
            const savedDraft = getSavedCuratorDraft(year, half);
            const hasSaved = Boolean(year && half && savedDraft?.cycleKey === `${year}-${half}`);
            if (curatorSelectedTracks.length > 0 || hasSaved) {
                markCuratorDraftChanged();
            }
        });
    }
    if (curatorBtnSaveCloud) {
        curatorBtnSaveCloud.addEventListener('click', () => promptAndSaveCuratorToCloud());
    }
    if (curatorBtnSaveDraft) {
        curatorBtnSaveDraft.addEventListener('click', () => saveCuratorDraft({ silent: false }));
    }
    if (curatorBtnDeleteDraft) {
        curatorBtnDeleteDraft.addEventListener('click', () => deleteCuratorDraft());
    }
    if (curatorDraftAutosave) {
        curatorDraftAutosave.checked = curatorDraftAutoSave;
        curatorDraftAutosave.addEventListener('change', (e) => {
            curatorDraftAutoSave = Boolean(e.target.checked);
            try {
                localStorage.setItem(CURATOR_DRAFT_AUTOSAVE_KEY, String(curatorDraftAutoSave));
            } catch {}
            if (curatorDraftAutoSave && curatorDraftDirty) {
                saveCuratorDraft({ silent: true });
            }
        });
    }
    if (curatorCycleSelect) {
        curatorCycleSelect.addEventListener('change', () => handleCuratorCycleSelectorChange());
    }
    if (curatorCyclePrev) {
        curatorCyclePrev.addEventListener('click', () => stepCuratorCycle(-1));
    }
    if (curatorCycleNext) {
        curatorCycleNext.addEventListener('click', () => stepCuratorCycle(1));
    }
    if (curatorExcludePast) {
        curatorExcludePast.addEventListener('change', () => {
            if (typeof clearBenchSelection === 'function') clearBenchSelection();
            renderCuratorView();
            const sel = getSelectedCuratorCycleParts();
            const year = curatorCurrentCycleInfo.year || sel.year || '';
            const half = curatorCurrentCycleInfo.half || sel.half || '';
            const savedDraft = getSavedCuratorDraft(year, half);
            const hasSaved = Boolean(year && half && savedDraft?.cycleKey === `${year}-${half}`);
            if (curatorSelectedTracks.length > 0 || hasSaved) {
                markCuratorDraftChanged();
            }
        });
    }
    if (curatorTargetCount) {
        curatorTargetCount.addEventListener('input', () => {
            const parsed = parseInt(curatorTargetCount.value, 10);
            if (Number.isFinite(parsed) && parsed >= 5 && parsed <= 50) {
                applyCuratorTargetCountValue(parsed, { clamp: false, markDirty: true });
            }
        });
        curatorTargetCount.addEventListener('change', () => {
            applyCuratorTargetCountValue(curatorTargetCount.value, { clamp: true, markDirty: true });
        });
    }
    if (curatorTargetMinus) {
        curatorTargetMinus.addEventListener('click', () => {
            const current = parseInt(curatorTargetCount?.value, 10) || 25;
            applyCuratorTargetCountValue(current - 1, { clamp: true, markDirty: true });
        });
    }
    if (curatorTargetPlus) {
        curatorTargetPlus.addEventListener('click', () => {
            const current = parseInt(curatorTargetCount?.value, 10) || 25;
            applyCuratorTargetCountValue(current + 1, { clamp: true, markDirty: true });
        });
    }

    if (curatorTabSelected && curatorTabBench) {
        curatorTabSelected.addEventListener('click', () => {
            curatorTabSelected.classList.add('active');
            curatorTabBench.classList.remove('active');
            if (curatorSelectedView) curatorSelectedView.classList.remove('d-none');
            if (curatorBenchView) curatorBenchView.classList.add('d-none');
        });
        curatorTabBench.addEventListener('click', () => {
            curatorTabBench.classList.add('active');
            curatorTabSelected.classList.remove('active');
            if (curatorBenchView) curatorBenchView.classList.remove('d-none');
            if (curatorSelectedView) curatorSelectedView.classList.add('d-none');
        });
    }

    if (curatorBenchSearch) {
        curatorBenchSearch.addEventListener('input', () => {
            renderCuratorBenchList();
        });
    }

    if (curatorBtnCopy) {
        curatorBtnCopy.addEventListener('click', copyCuratorPlaylistText);
    }
    if (curatorBtnClear) {
        curatorBtnClear.addEventListener('click', clearCuratorSelection);
    }
}

function getCuratorStageMonths(targetYear, targetHalf) {
    const y = parseInt(targetYear, 10);
    if (targetHalf === '1') {
        return [
            `${y - 1}-11`,
            `${y - 1}-12`,
            `${y}-01`,
            `${y}-02`,
            `${y}-03`,
            `${y}-04`,
            `${y}-05`
        ];
    } else {
        return [
            `${y}-05`,
            `${y}-06`,
            `${y}-07`,
            `${y}-08`,
            `${y}-09`,
            `${y}-10`,
            `${y}-11`
        ];
    }
}

function getCuratorTrackStagePlays(track, targetYear, targetHalf) {
    if (!track || !track.months) return 0;
    const mList = getCuratorStageMonths(targetYear, targetHalf);
    let count = 0;
    for (const m of mList) {
        if (track.months[m]) count += track.months[m];
    }
    return count;
}

async function loadCuratorCandidates(autoSelect = true, preserveSelected = false) {
    const { year, half } = getSelectedCuratorCycleParts();

    if (!year || !half) {
        curatorCurrentCycleInfo = {
            year: '',
            half: '',
            periodStr: 'Sin periodo seleccionado',
            cycleStart: ''
        };
        if (!preserveSelected) curatorSelectedTracks = [];
        curatorBenchTracks = [];
        curatorUpcomingCandidates = [];
        renderCuratorView();
        return;
    }

    const activeDb = await getActiveDatabase(true);
    if (!activeDb || !activeDb.tracksLookup) return;

    await loadUsedPlaylistTracksFromSupabase();
    const { usedByKey, usedByUri, checkedPlaylistsCount } = getUsedTracksFromSavedPlaylists(year, half);

    if (curatorSelectedList && autoSelect && !preserveSelected) {
        curatorSelectedList.innerHTML = '<div class="text-center text-secondary py-4"><i class="fa-solid fa-spinner fa-spin me-2"></i>Calculando candidatos de este periodo...</div>';
    }

    const targetCount = parseInt(curatorTargetCount?.value, 10) || 25;
    const excludePast = curatorExcludePast ? curatorExcludePast.checked : true;

    const yNum = parseInt(year, 10);
    const months = getCuratorStageMonths(year, half);
    let cycleStart = '';
    let periodStr = '';
    let cycleWindowStartMs = 0;
    let cycleWindowEndMs = 0;

    if (half === '1') {
        cycleStart = `${yNum - 1}-11-21`;
        periodStr = `21 Nov ${yNum - 1} — 20 May ${year}`;
        cycleWindowStartMs = new Date(yNum - 1, 10, 21, 0, 0, 0, 0).getTime();
        cycleWindowEndMs = new Date(yNum, 4, 20, 23, 59, 59, 999).getTime();
    } else {
        cycleStart = `${yNum}-05-21`;
        periodStr = `21 May ${yNum} — 20 Nov ${yNum}`;
        cycleWindowStartMs = new Date(yNum, 4, 21, 0, 0, 0, 0).getTime();
        cycleWindowEndMs = new Date(yNum, 10, 20, 23, 59, 59, 999).getTime();
    }

    curatorCurrentCycleInfo = {
        year,
        half,
        periodStr,
        cycleStart,
        cycleWindowStartMs,
        cycleWindowEndMs,
        checkedPlaylistsCount
    };

    // Recorrer catálogo
    const allCandidates = [];
    const seenTrackKeys = new Set();
    const tracksArray = Object.values(activeDb.tracksLookup);

    // Integración de escuchas delta en tiempo real de Last.fm (solo streams dentro del ciclo)
    const deltaMap = new Map();
    const deltaMetaMap = new Map();
    if (currentSource === 'unified' && Array.isArray(lastFmRecentDelta) && lastFmRecentDelta.length > 0) {
        lastFmRecentDelta.forEach(t => {
            const uts = t?.date?.uts ? parseInt(t.date.uts, 10) * 1000 : 0;
            if (!uts || uts < cycleWindowStartMs || uts > cycleWindowEndMs) return;
            const tName = t.name || '';
            const tArtist = t.artist ? (t.artist['#text'] || t.artist.name || '') : '';
            const k = `${normalizeKey(tName)}:::${normalizeKey(tArtist)}`;

            deltaMap.set(k, (deltaMap.get(k) || 0) + 1);
            if (!deltaMetaMap.has(k)) {
                deltaMetaMap.set(k, {
                    name: tName,
                    artist: tArtist,
                    album: t.album ? (t.album['#text'] || t.album.name || '') : '',
                    first: new Date(uts).toISOString().slice(0, 10)
                });
            }
        });
    }

    for (const t of tracksArray) {
        let periodPlays = 0;
        for (const m of months) {
            if (t.months && t.months[m]) {
                periodPlays += t.months[m];
            }
        }

        const trackKey = `${normalizeKey(t.name)}:::${normalizeKey(t.artist || '')}`;
        seenTrackKeys.add(trackKey);
        if (deltaMap.has(trackKey)) {
            periodPlays += deltaMap.get(trackKey);
        }

        if (periodPlays > 0) {
            const usedEntry = usedByKey.get(trackKey) || (t.uri ? usedByUri.get(t.uri) : null) || null;
            const usedInPlaylistName = usedEntry ? usedEntry.label : '';
            const usedInType = usedEntry ? usedEntry.type : '';
            const isUsedInPlaylist = Boolean(usedEntry);
            const firstDate = t.first || '';
            const firstMs = firstDate
                ? Date.parse(firstDate.length === 10 ? `${firstDate}T00:00:00` : firstDate)
                : NaN;
            const isFromPastStage = Boolean(!isNaN(firstMs) && firstMs < cycleWindowStartMs);

            allCandidates.push({
                name: t.name,
                artist: t.artist,
                album: t.album,
                uri: t.uri,
                plays: periodPlays,
                first: t.first,
                isUsedInPlaylist,
                usedInPlaylistName,
                usedInType,
                isFromPastStage,
                isPastYear: isUsedInPlaylist,
                isSurgeOrPeak: false,
                priorMax: 0
            });
        }
    }

    // Incluir canciones nuevas provenientes solo del delta reciente de Last.fm
    for (const [k, deltaCount] of deltaMap.entries()) {
        if (seenTrackKeys.has(k) || deltaCount <= 0) continue;
        const meta = deltaMetaMap.get(k);
        if (!meta) continue;

        const usedEntry = usedByKey.get(k) || null;
        const usedInPlaylistName = usedEntry ? usedEntry.label : '';
        const usedInType = usedEntry ? usedEntry.type : '';
        const isUsedInPlaylist = Boolean(usedEntry);

        allCandidates.push({
            name: meta.name,
            artist: meta.artist,
            album: meta.album,
            uri: '',
            plays: deltaCount,
            first: meta.first,
            isUsedInPlaylist,
            usedInPlaylistName,
            usedInType,
            isFromPastStage: false,
            isPastYear: isUsedInPlaylist,
            isSurgeOrPeak: false,
            priorMax: 0
        });
    }

    allCandidates.sort((a, b) => b.plays - a.plays);

    // Top 25 candidatas: solo canciones que NUNCA han entrado en playlists guardadas (Molva/Supabase)
    curatorUpcomingCandidates = allCandidates
        .filter(item => !item.isUsedInPlaylist)
        .slice(0, 25);

    // Guardamos la lista completa ordenada en curatorBenchTracks;
    // renderCuratorBenchList filtra por búsqueda, switch y selección sin perder los puestos #1..#25
    curatorBenchTracks = allCandidates;

    if (preserveSelected && Array.isArray(curatorSelectedTracks) && curatorSelectedTracks.length > 0) {
        const candidateByKey = new Map(allCandidates.map(item => [`${normalizeKey(item.name)}:::${normalizeKey(item.artist)}`, item]));
        curatorSelectedTracks = curatorSelectedTracks.map(t => {
            const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`;
            const fresh = candidateByKey.get(k);
            return fresh ? { ...t, ...fresh } : t;
        });
    } else {
        curatorSelectedTracks = [];
        if (autoSelect) {
            for (const item of allCandidates) {
                if (excludePast && item.isUsedInPlaylist) continue;
                if (curatorSelectedTracks.length < targetCount) {
                    curatorSelectedTracks.push(item);
                } else {
                    break;
                }
            }
        }
    }

    renderCuratorView();
}


// ====================================================
// HACEDOR DE TRACKLIST / CURADOR: DRAG & DROP & SELECCIÓN
// ====================================================

let draggedCuratorTrack = null;
let curatorBenchSelectedKeys = new Set();

window.onTracklistDragStart = function(event, index) {
    draggedCuratorTrack = { source: 'tracklist', index: index, data: curatorSelectedTracks[index] };
    event.dataTransfer.effectAllowed = 'move';
    try {
        event.dataTransfer.setData('text/plain', JSON.stringify(draggedCuratorTrack));
    } catch (e) {}
    event.currentTarget.classList.add('curator-dragging');
};

window.onTracklistDragOver = function(event, index) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const targetEl = event.currentTarget;
    const rect = targetEl.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    if (event.clientY < midY) {
        targetEl.classList.add('drag-over-top');
        targetEl.classList.remove('drag-over-bottom');
    } else {
        targetEl.classList.add('drag-over-bottom');
        targetEl.classList.remove('drag-over-top');
    }
};

window.onTracklistDragLeave = function(event, index) {
    event.currentTarget.classList.remove('drag-over-top', 'drag-over-bottom');
};

window.onTracklistDrop = function(event, targetIndex) {
    event.preventDefault();
    const targetEl = event.currentTarget;
    const isAbove = targetEl.classList.contains('drag-over-top');
    targetEl.classList.remove('drag-over-top', 'drag-over-bottom');

    let dropIndex = isAbove ? targetIndex : targetIndex + 1;

    let payload = draggedCuratorTrack;
    if (!payload) {
        try {
            const raw = event.dataTransfer.getData('text/plain');
            if (raw) payload = JSON.parse(raw);
        } catch (e) {}
    }

    if (!payload) return;

    if (payload.source === 'tracklist') {
        const fromIdx = payload.index;
        if (fromIdx === targetIndex) return;
        const [moved] = curatorSelectedTracks.splice(fromIdx, 1);
        if (fromIdx < dropIndex) dropIndex--;
        if (dropIndex < 0) dropIndex = 0;
        if (dropIndex > curatorSelectedTracks.length) dropIndex = curatorSelectedTracks.length;
        curatorSelectedTracks.splice(dropIndex, 0, moved);
        renderCuratorSelectedList();
        markCuratorDraftChanged();
    } else if (payload.source === 'bench') {
        const name = payload.data?.name || payload.name;
        const artist = payload.data?.artist || payload.artist;
        const trackKey = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        const alreadyInList = curatorSelectedTracks.some(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === trackKey);
        if (!alreadyInList) {
            const trackObj = curatorBenchTracks.find(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === trackKey) || payload.data;
            if (trackObj) {
                if (dropIndex > curatorSelectedTracks.length) dropIndex = curatorSelectedTracks.length;
                curatorSelectedTracks.splice(dropIndex, 0, { ...trackObj });
                renderCuratorView();
                markCuratorDraftChanged();
            }
        }
    }
    draggedCuratorTrack = null;
};

window.onTracklistDragEnd = function(event) {
    if (event.currentTarget) event.currentTarget.classList.remove('curator-dragging');
    document.querySelectorAll('.curator-track-item').forEach(el => {
        el.classList.remove('drag-over-top', 'drag-over-bottom', 'curator-dragging');
    });
    draggedCuratorTrack = null;
};

window.onBenchTrackDragStart = function(event, benchIndex, encName, encArtist) {
    const name = decodeURIComponent(encName);
    const artist = decodeURIComponent(encArtist);
    const benchItem = curatorBenchTracks.find(t => t.name === name && t.artist === artist) || { name, artist };
    draggedCuratorTrack = { source: 'bench', index: benchIndex, name, artist, data: benchItem };
    event.dataTransfer.effectAllowed = 'copyMove';
    try {
        event.dataTransfer.setData('text/plain', JSON.stringify(draggedCuratorTrack));
    } catch (e) {}
    event.currentTarget.classList.add('curator-dragging');
};

window.onTracklistContainerDragOver = function(event) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    const container = document.getElementById('curator-selected-list');
    if (container) container.classList.add('curator-container-dropzone-active');
};

window.onTracklistContainerDragLeave = function(event) {
    const container = document.getElementById('curator-selected-list');
    if (container && !container.contains(event.relatedTarget)) {
        container.classList.remove('curator-container-dropzone-active');
    }
};

window.onTracklistContainerDrop = function(event) {
    event.preventDefault();
    const container = document.getElementById('curator-selected-list');
    if (container) container.classList.remove('curator-container-dropzone-active');

    if (event.target.closest('.curator-track-item')) return;

    let payload = draggedCuratorTrack;
    if (!payload) {
        try {
            const raw = event.dataTransfer.getData('text/plain');
            if (raw) payload = JSON.parse(raw);
        } catch (e) {}
    }

    if (!payload) return;

    if (payload.source === 'bench') {
        const name = payload.data?.name || payload.name;
        const artist = payload.data?.artist || payload.artist;
        const trackKey = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        const alreadyInList = curatorSelectedTracks.some(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === trackKey);
        if (!alreadyInList) {
            const trackObj = curatorBenchTracks.find(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === trackKey) || payload.data;
            if (trackObj) {
                curatorSelectedTracks.push({ ...trackObj });
                renderCuratorView();
                markCuratorDraftChanged();
            }
        }
    } else if (payload.source === 'tracklist') {
        const fromIdx = payload.index;
        if (fromIdx !== undefined && fromIdx < curatorSelectedTracks.length - 1) {
            const [moved] = curatorSelectedTracks.splice(fromIdx, 1);
            curatorSelectedTracks.push(moved);
            renderCuratorSelectedList();
            markCuratorDraftChanged();
        }
    }
    draggedCuratorTrack = null;
};

// Selección Múltiple
window.toggleBenchItemSelect = function(event, encName, encArtist) {
    event.stopPropagation();
    const name = decodeURIComponent(encName);
    const artist = decodeURIComponent(encArtist);
    const key = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
    if (event.target.checked) {
        curatorBenchSelectedKeys.add(key);
    } else {
        curatorBenchSelectedKeys.delete(key);
    }
    updateCuratorBulkBar();
};

window.toggleSelectAllBenchVisible = function(event) {
    const isChecked = event.target.checked;
    const checkboxes = document.querySelectorAll('.curator-bench-checkbox');
    checkboxes.forEach(cb => {
        cb.checked = isChecked;
        const key = cb.getAttribute('data-track-key');
        if (key) {
            if (isChecked) curatorBenchSelectedKeys.add(key);
            else curatorBenchSelectedKeys.delete(key);
        }
    });
    updateCuratorBulkBar();
};

window.clearBenchSelection = function() {
    curatorBenchSelectedKeys.clear();
    const selectAllCb = document.getElementById('curator-select-all-bench');
    if (selectAllCb) selectAllCb.checked = false;
    document.querySelectorAll('.curator-bench-checkbox').forEach(cb => cb.checked = false);
    updateCuratorBulkBar();
};

window.addSelectedBenchTracks = function() {
    if (curatorBenchSelectedKeys.size === 0) return;

    const existingKeys = new Set(curatorSelectedTracks.map(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`));
    const activeDb = currentSource === 'unified' ? unifiedDb : spotifyDb;
    let addedCount = 0;

    for (const t of curatorBenchTracks) {
        const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`;
        if (curatorBenchSelectedKeys.has(k)) {
            if (!existingKeys.has(k)) {
                curatorSelectedTracks.push({ ...t });
                existingKeys.add(k);
                addedCount++;
            }
            curatorBenchSelectedKeys.delete(k);
        }
    }

    if (curatorBenchSelectedKeys.size > 0 && activeDb && activeDb.tracksLookup) {
        for (const t of Object.values(activeDb.tracksLookup)) {
            const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`;
            if (!curatorBenchSelectedKeys.has(k) || existingKeys.has(k)) continue;
            curatorSelectedTracks.push({
                name: t.name,
                artist: t.artist,
                album: t.album,
                uri: t.uri,
                plays: t.plays || 0,
                first: t.first,
                isUsedInPlaylist: false,
                isPastYear: false,
                isSurgeOrPeak: false
            });
            existingKeys.add(k);
            curatorBenchSelectedKeys.delete(k);
            addedCount++;
        }
    }

    curatorBenchSelectedKeys.clear();
    const selectAllCb = document.getElementById('curator-select-all-bench');
    if (selectAllCb) selectAllCb.checked = false;

    renderCuratorView();
    if (addedCount > 0) {
        markCuratorDraftChanged();
        if (typeof showEngagementToast === 'function') {
            showEngagementToast('<i class="fa-solid fa-list-check text-brand"></i>', 'Tracklist Actualizado', `Se añadieron ${addedCount} canciones al tracklist.`);
        }
    }
};

function updateCuratorBulkBar() {
    const bulkBar = document.getElementById('curator-bulk-bar');
    const bulkCount = document.getElementById('curator-bulk-count');
    const bulkBtn = document.getElementById('curator-bulk-add-btn');
    const size = curatorBenchSelectedKeys.size;
    if (!bulkBar) return;

    if (size > 0) {
        bulkBar.classList.remove('d-none');
        if (bulkCount) bulkCount.textContent = `${size} seleccionada${size === 1 ? '' : 's'}`;
        if (bulkBtn) bulkBtn.innerHTML = `<i class="fa-solid fa-plus me-1"></i> Añadir (${size})`;
    } else {
        bulkBar.classList.add('d-none');
    }
}

// Mezcla / Shuffle de Tracklist
window.shuffleCuratorTracklist = function() {
    if (curatorSelectedTracks.length <= 1) return;
    for (let i = curatorSelectedTracks.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [curatorSelectedTracks[i], curatorSelectedTracks[j]] = [curatorSelectedTracks[j], curatorSelectedTracks[i]];
    }
    renderCuratorSelectedList();
    triggerGoogleDriveAutoSync();
    if (typeof showEngagementToast === 'function') {
        showEngagementToast('<i class="fa-solid fa-shuffle text-primary"></i>', 'Tracklist Mezclado', 'Se reordenó aleatoriamente el tracklist.');
    }
};

window.toggleCuratorShowAllCandidates = function() {
    curatorShowAllCandidates = !curatorShowAllCandidates;
    renderCuratorBenchList();
};

function renderCuratorUpcomingPanel() {
    const metaBarEl = document.getElementById('curator-upcoming-meta-bar');
    const progressEl = document.getElementById('curator-upcoming-progress');
    const cutBadgeEl = document.getElementById('curator-upcoming-cut-badge');
    const titleEl = document.getElementById('curator-candidates-title');
    const iconEl = document.getElementById('curator-candidates-icon');
    const tabLabelEl = document.getElementById('curator-tab-bench-label');

    const { year, half, cycleWindowStartMs, cycleWindowEndMs } = curatorCurrentCycleInfo;
    const isUpcoming = isUpcomingCuratorCycle(year, half);

    if (titleEl) {
        const currentTarget = parseInt(curatorTargetCount?.value, 10) || 25;
        titleEl.textContent = isUpcoming ? `Próxima Playlist · Top ${currentTarget}` : 'Candidatas del Periodo';
    }
    if (iconEl) {
        iconEl.className = isUpcoming ? 'fa-solid fa-bolt text-purple' : 'fa-solid fa-box-archive text-purple opacity-75';
    }
    if (tabLabelEl) {
        tabLabelEl.textContent = isUpcoming ? 'Próxima' : 'Candidatas';
    }

    if (!metaBarEl) return;
    if (!isUpcoming) {
        metaBarEl.classList.add('d-none');
        metaBarEl.classList.remove('d-flex');
        return;
    }

    metaBarEl.classList.remove('d-none');
    metaBarEl.classList.add('d-flex');

    if (progressEl && cycleWindowStartMs && cycleWindowEndMs) {
        const nowMs = Date.now();
        const totalDays = Math.max(1, Math.round((cycleWindowEndMs - cycleWindowStartMs) / 86400000));
        const elapsedDays = Math.min(totalDays, Math.max(1, Math.floor((nowMs - cycleWindowStartMs) / 86400000) + 1));
        const remainingDays = Math.max(0, totalDays - elapsedDays);
        const pct = Math.min(100, Math.round((elapsedDays / totalDays) * 100));
        progressEl.innerHTML = `
            <i class="fa-regular fa-clock" style="color: #c084fc;"></i>
            <span>Día <span class="text-white fw-bold">${elapsedDays}</span> <span class="text-secondary fw-normal">/ ${totalDays}</span></span>
            <span class="badge rounded-pill fw-bold" style="background: rgba(168, 85, 247, 0.28); color: #f3e8ff; border: 1px solid rgba(192, 132, 252, 0.45); font-size: 0.72rem; padding: 4px 9px;">${pct}%</span>
        `;
        const fillEl = document.getElementById('curator-upcoming-progress-fill');
        if (fillEl) {
            fillEl.style.width = `${pct}%`;
            fillEl.setAttribute('aria-valuenow', String(pct));
        }
        const submetaEl = document.getElementById('curator-upcoming-submeta');
        if (submetaEl) {
            const molvaText = curatorCurrentCycleInfo.checkedPlaylistsCount
                ? `${curatorCurrentCycleInfo.checkedPlaylistsCount} playlists Molva filtradas`
                : 'Sin playlists previas filtradas';
            submetaEl.innerHTML = `
                <span>Faltan <strong class="text-white fw-semibold">${remainingDays} días</strong> para cerrar ciclo</span>
                <span>${molvaText}</span>
            `;
        }
    }

    const targetCount = parseInt(curatorTargetCount?.value, 10) || 25;
    const candidates = curatorUpcomingCandidates || [];
    if (cutBadgeEl) {
        if (candidates.length === 0) {
            cutBadgeEl.textContent = 'Sin streams aún';
        } else {
            const cutIndex = Math.min(targetCount, candidates.length) - 1;
            const cutPlays = candidates[cutIndex]?.plays || 0;
            cutBadgeEl.textContent = `Corte Top ${targetCount}: ${cutPlays} streams`;
        }
    }
}

let curatorCyclesCollapsed = true;

window.toggleCuratorCyclesOverview = function() {
    curatorCyclesCollapsed = !curatorCyclesCollapsed;
    const bodyEl = document.getElementById('curator-cycles-body');
    const btnEl = document.getElementById('curator-cycles-toggle');
    if (bodyEl) bodyEl.classList.toggle('d-none', curatorCyclesCollapsed);
    if (btnEl) btnEl.textContent = curatorCyclesCollapsed ? 'Mostrar' : 'Ocultar';
};

window.selectCuratorCycle = function(year, half) {
    if (!year || !half) return;
    setSelectedCuratorCycleParts(String(year), String(half));
    handleCuratorCycleSelectorChange();
};

window.selectRegisteredMolvaPlaylist = function(playlistId) {
    const sel = getSelectedCuratorCycleParts();
    const year = curatorCurrentCycleInfo.year || sel.year || '';
    const half = curatorCurrentCycleInfo.half || sel.half || '';
    if (!year || !half || !playlistId) return;
    if (curatorDraftDirty && curatorSelectedTracks.length > 0) {
        if (!confirm('Tienes cambios sin guardar. ¿Deseas cargar esta playlist de Molva?')) {
            return;
        }
    }
    const registered = getRegisteredPlaylistsForCycle(year, half);
    const chosen = registered.find(r => r.id === playlistId);
    if (!chosen) return;
    applyRegisteredPlaylistRow(chosen, year, half);
    loadCuratorCandidates(false, true);
};

function renderCuratorCyclesOverview() {
    const gridEl = document.getElementById('curator-cycles-grid');
    const summaryEl = document.getElementById('curator-cycles-summary');
    if (!gridEl) return;

    const upcoming = getUpcomingCuratorCycle();
    const maxYear = parseInt(upcoming.year, 10);
    const sel = getSelectedCuratorCycleParts();
    const activeYear = curatorCurrentCycleInfo.year || sel.year || '';
    const activeHalf = curatorCurrentCycleInfo.half || sel.half || '';
    const allDrafts = getAllSavedCuratorDrafts();

    const molvaByCycle = new Map();
    (curatorSavedPlaylists || []).forEach(row => {
        if (!row?.cycle_year || !row?.cycle_half) return;
        const k = `${row.cycle_year}-${row.cycle_half}`;
        const name = (row.settings?.playlist_name || row.id || 'Molva').trim();
        const prev = molvaByCycle.get(k) || [];
        prev.push(name);
        molvaByCycle.set(k, prev);
    });

    const cycles = [];
    for (let y = maxYear; y >= 2019; y--) {
        for (const h of ['2', '1']) {
            if (y === maxYear && Number(h) > Number(upcoming.half)) continue;
            cycles.push({ year: String(y), half: h });
        }
    }

    let molvaCount = 0;
    let draftCount = 0;

    const html = cycles.map(({ year, half }) => {
        const key = `${year}-${half}`;
        const isActive = activeYear === year && activeHalf === half;
        const molvaNames = molvaByCycle.get(key) || [];
        const draft = allDrafts[key];
        const hasDraft = Boolean(draft && Array.isArray(draft.tracks) && draft.tracks.length > 0);
        const isMolva = molvaNames.length > 0;

        if (isMolva) molvaCount++;
        else if (hasDraft) draftCount++;

        let stateClass = '';
        let statusTag = '';
        let titleAttr = `${year} · ${half === '1' ? '1ra Mitad' : '2da Mitad'}`;

        if (isMolva) {
            stateClass = 'is-molva';
            statusTag = '<i class="fa-solid fa-check"></i>';
            titleAttr += ` · En Molva: ${molvaNames.join(', ')}`;
        } else if (hasDraft) {
            stateClass = 'is-draft';
            const target = draft.targetCount || 25;
            statusTag = `<span>${draft.tracks.length}/${target}</span>`;
            titleAttr += ` · Borrador guardado (${draft.tracks.length}/${target})`;
        }

        const isNext = isUpcomingCuratorCycle(year, half);
        const nextDot = isNext ? '<i class="fa-solid fa-bolt" style="font-size: 0.62rem; color: #c084fc;"></i>' : '';

        return `
            <button type="button"
                    class="curator-cycle-chip ${stateClass} ${isActive ? 'is-active' : ''}"
                    onclick="selectCuratorCycle('${year}', '${half}')"
                    title="${titleAttr}">
                ${nextDot}
                <span>${year}-${half}</span>
                ${statusTag}
            </button>
        `;
    }).join('');

    gridEl.innerHTML = html;
    if (summaryEl) {
        summaryEl.textContent = `${molvaCount} en Molva · ${draftCount} con borrador`;
    }

    const variantsEl = document.getElementById('curator-registered-variants');
    if (variantsEl) {
        const registeredForActive = getRegisteredPlaylistsForCycle(activeYear, activeHalf);
        if (registeredForActive.length > 1) {
            const activeRegId = curatorActiveRegisteredPlaylistId || registeredForActive[0].id;
            const labelHtml = `<span class="text-secondary me-1" style="font-size: 0.7rem;">Registradas en ${activeYear}-${activeHalf}:</span>`;
            const pillsHtml = registeredForActive.map(row => {
                const name = getRegisteredPlaylistDisplayName(row) || row.id;
                const count = Array.isArray(row.selected_tracks) ? row.selected_tracks.length : 0;
                const isSelected = row.id === activeRegId;
                return `
                    <button type="button"
                            class="curator-cycle-chip is-molva ${isSelected ? 'is-active' : ''}"
                            onclick="selectRegisteredMolvaPlaylist('${encodeJsUriArg(row.id)}')">
                        <span>${escapeCuratorHtml(name)}</span>
                        <span class="opacity-75">${count}</span>
                    </button>
                `;
            }).join('');
            variantsEl.innerHTML = labelHtml + pillsHtml;
            variantsEl.classList.remove('d-none');
        } else {
            variantsEl.innerHTML = '';
            variantsEl.classList.add('d-none');
        }
    }
}

function renderCuratorView() {
    if (curatorPeriodBadge) {
        const periodText = curatorCurrentCycleInfo.periodStr || 'Sin periodo seleccionado';
        curatorPeriodBadge.innerHTML = `<i class="fa-regular fa-clock me-1"></i> ${periodText}`;
    }
    if (curatorCycleStateBadge) {
        const { year, half } = curatorCurrentCycleInfo;
        if (year && half) {
            const isUpcoming = isUpcomingCuratorCycle(year, half);
            curatorCycleStateBadge.classList.remove('d-none', 'is-upcoming', 'is-closed');
            curatorCycleStateBadge.classList.add(isUpcoming ? 'is-upcoming' : 'is-closed');
            curatorCycleStateBadge.innerHTML = isUpcoming
                ? '<i class="fa-solid fa-bolt"></i> Próximo'
                : '<i class="fa-regular fa-calendar-check"></i> Cerrado';
        } else {
            curatorCycleStateBadge.classList.add('d-none');
        }
    }
    syncCuratorTargetStepperButtons();
    syncCuratorCycleNavButtons();

    const targetCount = parseInt(curatorTargetCount?.value, 10) || 25;
    const selectedCount = curatorSelectedTracks.length;

    if (curatorCounterBadge) {
        curatorCounterBadge.textContent = `${selectedCount} / ${targetCount} en tracklist`;
        if (selectedCount === targetCount) {
            curatorCounterBadge.style.color = '#4ade80';
            curatorCounterBadge.style.background = 'rgba(34, 197, 94, 0.14)';
            curatorCounterBadge.style.borderColor = 'rgba(34, 197, 94, 0.35)';
        } else if (selectedCount < targetCount) {
            curatorCounterBadge.style.color = '#fde047';
            curatorCounterBadge.style.background = 'rgba(234, 179, 8, 0.14)';
            curatorCounterBadge.style.borderColor = 'rgba(234, 179, 8, 0.35)';
        } else {
            curatorCounterBadge.style.color = '#38bdf8';
            curatorCounterBadge.style.background = 'rgba(56, 189, 248, 0.14)';
            curatorCounterBadge.style.borderColor = 'rgba(56, 189, 248, 0.35)';
        }
    }

    if (curatorSelectedNum) curatorSelectedNum.textContent = selectedCount;

    renderCuratorCyclesOverview();
    renderCuratorUpcomingPanel();
    renderCuratorSelectedList();
    renderCuratorBenchList();
    updateCuratorDraftStatusUI();
}

window.changeCuratorTrackPosition = function(fromIndex, newPosVal) {
    let targetPos = parseInt(newPosVal, 10);
    const max = curatorSelectedTracks.length;
    if (isNaN(targetPos)) {
        renderCuratorSelectedList();
        return;
    }
    if (targetPos < 1) targetPos = 1;
    if (targetPos > max) targetPos = max;

    const toIndex = targetPos - 1;
    if (toIndex === fromIndex) {
        renderCuratorSelectedList();
        return;
    }

    const [moved] = curatorSelectedTracks.splice(fromIndex, 1);
    curatorSelectedTracks.splice(toIndex, 0, moved);
    renderCuratorSelectedList();
    markCuratorDraftChanged();
};

function encodeJsUriArg(str) {
    return encodeURIComponent(str || '').replace(/'/g, '%27');
}

function escapeCuratorHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

function renderCuratorSelectedList() {
    if (!curatorSelectedList) return;

    if (!curatorCurrentCycleInfo.year || !curatorCurrentCycleInfo.half) {
        curatorSelectedList.innerHTML = `
            <div class="text-center py-5 text-secondary">
                <i class="fa-regular fa-calendar-check fs-2 mb-2 text-primary opacity-50"></i>
                <div class="fw-semibold text-white mb-1">Sin periodo seleccionado</div>
                <div class="small text-muted" style="max-width: 360px; margin: 0 auto; font-size: 0.76rem;">
                    Elige un año y un periodo (1ra o 2da mitad) en los selectores superiores para comenzar.
                </div>
            </div>
        `;
        return;
    }

    if (curatorSelectedTracks.length === 0) {
        curatorSelectedList.innerHTML = `
            <div class="curator-dropzone-empty p-4 text-center rounded-3 border border-dashed border-secondary border-opacity-30"
                 ondragover="onTracklistContainerDragOver(event)"
                 ondrop="onTracklistContainerDrop(event)">
                <div class="rounded-circle p-3 d-inline-flex align-items-center justify-content-center mb-2" style="background: rgba(168,85,247,0.12); color: #c084fc;">
                    <i class="fa-solid fa-compact-disc fs-3"></i>
                </div>
                <div class="fw-bold text-white mb-1" style="font-size: 0.90rem;">Tu tracklist está vacío</div>
                <div class="small text-muted mb-0" style="max-width: 360px; margin: 0 auto; font-size: 0.74rem;">
                    Arrastra canciones aquí desde la columna de candidatas, usa el botón <b>"+"</b> o marca varias casillas para añadirlas en bloque.
                </div>
            </div>
        `;
        return;
    }

    const totalTracks = curatorSelectedTracks.length;
    let html = '';
    curatorSelectedTracks.forEach((t, i) => {
        const trackName = t.name || t.track || t.title || 'Sin título';
        const trackArtist = t.artist || t.artistName || 'Artista desconocido';
        const artKey = `track::${normalizeKey(trackName)}::${normalizeKey(trackArtist)}`;
        const coverImg = artCache[artKey] || FALLBACK_ART_SVG;
        const imgId = `curator-art-sel-${i}`;

        html += `
            <div class="curator-track-item"
                 draggable="true"
                 data-index="${i}"
                 ondragstart="onTracklistDragStart(event, ${i})"
                 ondragover="onTracklistDragOver(event, ${i})"
                 ondragleave="onTracklistDragLeave(event, ${i})"
                 ondrop="onTracklistDrop(event, ${i})"
                 ondragend="onTracklistDragEnd(event)">
                <img id="${imgId}" src="${coverImg}" loading="lazy" decoding="async" class="rounded flex-shrink-0" style="width: 38px; height: 38px; object-fit: cover;" onerror="safeImgError(this)" alt="Cover">
                <div class="curator-track-info">
                    <div class="curator-track-title" title="${escapeCuratorHtml(trackName)}">${escapeCuratorHtml(trackName)}</div>
                    <div class="d-flex align-items-center gap-1.5 flex-wrap">
                        <span class="curator-track-artist" title="${escapeCuratorHtml(trackArtist)}">${escapeCuratorHtml(trackArtist)}</span>
                        ${t.isUsedInPlaylist ? (t.usedInType === 'draft' ? `<span class="curator-badge-draft" title="En borrador de: ${escapeCuratorHtml(t.usedInPlaylistName)}">Borrador: ${escapeCuratorHtml(t.usedInPlaylistName)}</span>` : `<span class="curator-badge-past" title="Ya pertenece a: ${escapeCuratorHtml(t.usedInPlaylistName)}">En: ${escapeCuratorHtml(t.usedInPlaylistName)}</span>`) : ''}
                    </div>
                </div>
                <div class="d-flex align-items-center gap-1.5 flex-shrink-0 ms-auto">
                    <span class="curator-badge-plays" title="${t.plays} reproducciones">
                        ${t.plays}
                    </span>
                    <input type="number"
                           class="curator-pos-input"
                           value="${i + 1}"
                           min="1"
                           max="${totalTracks}"
                           onchange="changeCuratorTrackPosition(${i}, this.value)"
                           onkeydown="if(event.key==='Enter'){this.blur();}"
                           title="Posición en tracklist (cambia el número para reordenar)">
                    <button type="button" class="curator-action-btn text-danger p-1" onclick="removeCuratorTrack(${i})" title="Quitar de mi tracklist">
                        <i class="fa-solid fa-xmark" style="font-size: 0.85rem;"></i>
                    </button>
                </div>
            </div>
        `;

        if (!artCache[artKey]) {
            resolveSpotifyArtwork(trackName, trackArtist, 'track', imgId);
        }
    });

    curatorSelectedList.innerHTML = html;
}

function renderCuratorBenchList() {
    if (!curatorBenchList) return;

    if (!curatorCurrentCycleInfo.year || !curatorCurrentCycleInfo.half) {
        curatorBenchList.innerHTML = `
            <div class="text-center py-5 text-secondary">
                <i class="fa-solid fa-layer-group fs-2 mb-2 text-secondary opacity-40"></i>
                <div class="fw-semibold text-white mb-1">Candidatas en espera</div>
                <div class="small text-muted" style="max-width: 300px; margin: 0 auto; font-size: 0.74rem;">
                    Selecciona un año y un periodo arriba para cargar las candidatas.
                </div>
            </div>
        `;
        return;
    }

    const query = (curatorBenchSearch?.value || '').trim().toLowerCase();
    const excludePast = curatorExcludePast ? curatorExcludePast.checked : true;
    const isUpcoming = isUpcomingCuratorCycle(curatorCurrentCycleInfo.year, curatorCurrentCycleInfo.half);
    const targetCount = parseInt(curatorTargetCount?.value, 10) || 25;
    const selectedKeys = new Set(curatorSelectedTracks.map(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`));

    let baseBench = excludePast
        ? curatorBenchTracks.filter(t => !t.isUsedInPlaylist)
        : curatorBenchTracks;

    let displayList = [];
    let isTop25View = false;

    if (query) {
        const benchMatches = baseBench.filter(t =>
            (t.name || '').toLowerCase().includes(query) ||
            (t.artist || '').toLowerCase().includes(query) ||
            (t.album || '').toLowerCase().includes(query)
        );

        const seenMatchKeys = new Set(benchMatches.map(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`));
        const catalogMatches = [];
        const activeDb = currentSource === 'unified' ? unifiedDb : spotifyDb;
        const { usedByKey, usedByUri } = getUsedTracksFromSavedPlaylists(curatorCurrentCycleInfo.year, curatorCurrentCycleInfo.half);

        if (activeDb && activeDb.tracksLookup) {
            for (const t of Object.values(activeDb.tracksLookup)) {
                const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`;
                if (seenMatchKeys.has(k)) continue;
                if ((t.name || '').toLowerCase().includes(query) ||
                    (t.artist || '').toLowerCase().includes(query) ||
                    (t.album || '').toLowerCase().includes(query)) {
                    const usedEntry = usedByKey.get(k) || (t.uri ? usedByUri.get(t.uri) : null) || null;
                    if (excludePast && usedEntry) continue;
                    catalogMatches.push({
                        name: t.name,
                        artist: t.artist,
                        album: t.album,
                        uri: t.uri,
                        plays: t.plays || 0,
                        first: t.first,
                        isUsedInPlaylist: Boolean(usedEntry),
                        usedInPlaylistName: usedEntry ? usedEntry.label : '',
                        usedInType: usedEntry ? usedEntry.type : '',
                        isPastYear: Boolean(usedEntry),
                        isSurgeOrPeak: false,
                        fromFullCatalog: true
                    });
                }
            }
            catalogMatches.sort((a, b) => b.plays - a.plays);
        }

        displayList = [...benchMatches, ...catalogMatches];
    } else if (isUpcoming) {
        isTop25View = !curatorShowAllCandidates;
        displayList = curatorShowAllCandidates ? baseBench : baseBench.slice(0, 25);
    } else {
        displayList = baseBench.filter(t => !selectedKeys.has(`${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`));
    }

    const totalEligibleCount = isUpcoming && !query && !curatorShowAllCandidates
        ? Math.min(25, baseBench.length)
        : displayList.length;

    const benchBadge = document.getElementById('curator-bench-count-badge');
    if (benchBadge) benchBadge.textContent = isUpcoming && !query ? `${displayList.length}/${baseBench.length}` : displayList.length;
    if (curatorBenchNum) curatorBenchNum.textContent = totalEligibleCount;

    if (displayList.length === 0) {
        curatorBenchList.innerHTML = `
            <div class="text-center py-4 text-secondary">
                <i class="fa-solid fa-magnifying-glass fs-5 mb-1 opacity-50"></i>
                <div class="small">${query ? 'No se encontraron canciones en la lista o catálogo.' : 'Aún no hay candidatas elegibles para este periodo.'}</div>
            </div>
        `;
        updateCuratorBulkBar();
        return;
    }

    const cutIndex = Math.min(targetCount, baseBench.length) - 1;
    const cutPlays = baseBench[cutIndex]?.plays || 0;

    let html = '';
    const renderItems = query ? displayList.slice(0, 100) : displayList.slice(0, 120);

    renderItems.forEach((t, i) => {
        const trackName = t.name || t.track || t.title || 'Sin título';
        const trackArtist = t.artist || t.artistName || 'Artista desconocido';
        const artKey = `track::${normalizeKey(trackName)}::${normalizeKey(trackArtist)}`;
        const coverImg = artCache[artKey] || FALLBACK_ART_SVG;
        const imgId = `curator-art-bench-${i}`;
        const trackKey = `${normalizeKey(trackName)}:::${normalizeKey(trackArtist)}`;
        const isInTracklist = selectedKeys.has(trackKey);
        const isChecked = curatorBenchSelectedKeys.has(trackKey);

        const rank = isUpcoming && !query ? (i + 1) : null;
        const inCut = rank !== null && rank <= targetCount;

        if (rank !== null && i === targetCount) {
            html += `<div class="curator-cut-divider">Línea de corte (Top ${targetCount}) · En pelea hacia #${targetCount}</div>`;
        }

        const diff = t.plays - cutPlays;
        const diffLabel = rank !== null
            ? (inCut ? (rank === targetCount ? 'En corte' : `+${diff}`) : (diff === 0 ? 'Empate' : `${diff}`))
            : '';

        const safeArgName = encodeJsUriArg(trackName);
        const safeArgArtist = encodeJsUriArg(trackArtist);
        const safeTitleName = escapeCuratorHtml(trackName);
        const safeTitleArtist = escapeCuratorHtml(trackArtist);
        const safeUsedLabel = escapeCuratorHtml(t.usedInPlaylistName);

        html += `
            <div class="curator-track-item ${rank !== null ? (inCut ? 'border-opacity-25' : 'opacity-75') : ''}"
                 ${!isInTracklist ? `draggable="true" ondragstart="onBenchTrackDragStart(event, ${i}, '${safeArgName}', '${safeArgArtist}')"` : ''}>
                ${!isInTracklist
                    ? `<input type="checkbox"
                              class="form-check-input curator-bench-checkbox flex-shrink-0"
                              data-track-key="${trackKey}"
                              ${isChecked ? 'checked' : ''}
                              onchange="toggleBenchItemSelect(event, '${safeArgName}', '${safeArgArtist}')"
                              style="cursor: pointer; width: 15px; height: 15px; margin: 0;">`
                    : `<span class="text-success d-inline-flex align-items-center justify-content-center flex-shrink-0" style="width: 15px; height: 15px;" title="Ya en Mi Tracklist"><i class="fa-solid fa-check" style="font-size: 0.72rem;"></i></span>`
                }
                ${rank !== null ? `<span class="curator-rank-pill ${inCut ? 'in-cut' : 'bubble'}">#${rank}</span>` : ''}
                <img id="${imgId}" src="${coverImg}" loading="lazy" decoding="async" class="rounded flex-shrink-0" style="width: 34px; height: 34px; object-fit: cover;" onerror="safeImgError(this)" alt="Cover">
                <div class="curator-track-info">
                    <div class="curator-track-title" title="${safeTitleName}">${safeTitleName}</div>
                    <div class="d-flex align-items-center gap-1 flex-wrap">
                        <span class="curator-track-artist" title="${safeTitleArtist}">${safeTitleArtist}</span>
                        ${t.isUsedInPlaylist ? (t.usedInType === 'draft' ? `<span class="curator-badge-draft" title="En borrador del ciclo ${safeUsedLabel}">Borrador: ${safeUsedLabel}</span>` : `<span class="curator-badge-past" title="Ya está en la playlist: ${safeUsedLabel}">En: ${safeUsedLabel}</span>`) : (t.fromFullCatalog ? '<span class="curator-badge-past" title="Canción de tu catálogo completo">Catálogo Total</span>' : (t.isFromPastStage ? '<span class="curator-badge-past" title="De etapa anterior, sin usar en playlists">Elegible</span>' : ''))}
                    </div>
                </div>
                <div class="d-flex align-items-center gap-1.5 flex-shrink-0 ms-auto">
                    ${diffLabel ? `<span class="text-secondary d-none d-sm-inline" style="font-size: 0.66rem;" title="Diferencia vs puesto de corte #${targetCount}">${diffLabel}</span>` : ''}
                    <span class="curator-badge-plays" title="${t.plays} reproducciones">
                        ${t.plays}
                    </span>
                    ${isInTracklist
                        ? '<span class="badge rounded-pill" style="background: rgba(34,197,94,0.16); color: #4ade80; border: 1px solid rgba(34,197,94,0.35); font-size: 0.62rem;">En lista</span>'
                        : `<button type="button" class="btn btn-sm btn-outline-brand rounded-circle p-0 d-flex align-items-center justify-content-center flex-shrink-0" style="width: 26px; height: 26px;" onclick="addCuratorTrackFromBench('${safeArgName}', '${safeArgArtist}')" title="Añadir a mi tracklist"><i class="fa-solid fa-plus" style="font-size: 0.72rem;"></i></button>`
                    }
                </div>
            </div>
        `;

        if (!artCache[artKey]) {
            resolveSpotifyArtwork(trackName, trackArtist, 'track', imgId);
        }
    });

    if (isUpcoming && !query && baseBench.length > 25) {
        html += `
            <div class="text-center pt-2 pb-1">
                <button type="button" class="btn btn-sm btn-outline-secondary rounded-pill px-3 py-1 text-secondary" style="font-size: 0.72rem;" onclick="toggleCuratorShowAllCandidates()">
                    ${isTop25View ? `Ver todas las candidatas (+${baseBench.length - 25})` : `Volver al Top 25`}
                </button>
            </div>
        `;
    }

    curatorBenchList.innerHTML = html;
    updateCuratorBulkBar();
}

window.moveCuratorTrack = function(index, direction) {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= curatorSelectedTracks.length) return;
    const tmp = curatorSelectedTracks[index];
    curatorSelectedTracks[index] = curatorSelectedTracks[targetIdx];
    curatorSelectedTracks[targetIdx] = tmp;
    renderCuratorSelectedList();
    markCuratorDraftChanged();
};

window.removeCuratorTrack = function(index) {
    if (index < 0 || index >= curatorSelectedTracks.length) return;
    curatorSelectedTracks.splice(index, 1);
    renderCuratorView();
    markCuratorDraftChanged();
};

window.addCuratorTrackFromBench = function(encName, encArtist) {
    const name = decodeURIComponent(encName);
    const artist = decodeURIComponent(encArtist);
    const key = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
    if (curatorSelectedTracks.some(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === key)) {
        return;
    }

    const foundInBench = curatorBenchTracks.find(t => `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}` === key);
    if (foundInBench) {
        curatorSelectedTracks.push({ ...foundInBench });
        renderCuratorView();
        markCuratorDraftChanged();
        return;
    }

    const activeDb = currentSource === 'unified' ? unifiedDb : spotifyDb;
    if (activeDb && activeDb.tracksLookup) {
        const t = Object.values(activeDb.tracksLookup).find(item => `${normalizeKey(item.name)}:::${normalizeKey(item.artist)}` === key);
        if (t) {
            curatorSelectedTracks.push({
                name: t.name,
                artist: t.artist,
                album: t.album,
                uri: t.uri,
                plays: t.plays || 0,
                first: t.first,
                isUsedInPlaylist: false,
                isPastYear: false,
                isSurgeOrPeak: false
            });
            renderCuratorView();
            markCuratorDraftChanged();
        }
    }
};

async function copyCuratorPlaylistText() {
    if (curatorSelectedTracks.length === 0) {
        alert('No hay canciones en la selección actual para copiar.');
        return;
    }

    const { year, half, periodStr } = curatorCurrentCycleInfo;
    const halfName = half === '1' ? '1ra Mitad (Ene-May)' : '2da Mitad (Jun-Nov)';
    const customName = (curatorPlaylistName?.value || readStoredCuratorPlaylistName(year, half)).trim();
    const title = customName || (year && half ? `Mi Playlist ${year} - ${halfName}` : 'Mi Playlist Curada');

    let text = `🎵 ${title}\n📅 Periodo: ${periodStr}\n\n`;
    curatorSelectedTracks.forEach((t, i) => {
        text += `${i + 1}. ${t.artist} - ${t.name}\n`;
    });
    text += `\nGenerado con SpotiTracker`;

    try {
        await navigator.clipboard.writeText(text);
        alert(`¡Lista copiada al portapapeles!\n\n${curatorSelectedTracks.length} canciones listas para pegar.`);
    } catch (err) {
        prompt('Copia tu lista manualmente:', text);
    }
}

async function createCuratorSpotifyPlaylist() {
    const activeToken = await getValidAccessToken();
    if (!activeToken) {
        if (confirm('Para guardar la playlist directamente en tu cuenta de Spotify necesitas iniciar sesión con Spotify.\n\n¿Deseas iniciar sesión ahora?')) {
            redirectToSpotifyLogin();
        }
        return;
    }

    if (curatorSelectedTracks.length === 0) {
        alert('No hay canciones seleccionadas en la playlist.');
        return;
    }

    const { year, half, periodStr } = curatorCurrentCycleInfo;
    const halfName = half === '1' ? '1ra Mitad' : '2da Mitad';
    const customName = (curatorPlaylistName?.value || readStoredCuratorPlaylistName(year, half)).trim();
    const playlistTitle = customName || (year && half ? `Top ${year} - ${halfName} (SpotiTracker)` : 'Top Curada (SpotiTracker)');

    try {
        const payload = {
            name: playlistTitle,
            description: `Playlist semestral curada (${periodStr}) con ${curatorSelectedTracks.length} temas. Generada en SpotiTracker.`,
            public: false
        };

        const createRes = await createSpotifyPlaylistWithDetails(payload);

        if (!createRes || !createRes.id) {
            throw new Error('Spotify no devolvió un identificador de playlist.');
        }

        const urisToAdd = [];
        const activeDb = await getActiveDatabase();

        for (const t of curatorSelectedTracks) {
            let trackUri = t.uri;

            // 1. Si no tiene URI o no empieza con spotify:track:, buscar en los catálogos cargados
            if (!trackUri || !trackUri.startsWith('spotify:track:')) {
                const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist || '')}`;
                if (activeDb?.tracksLookup?.[k]?.uri) {
                    trackUri = activeDb.tracksLookup[k].uri;
                } else if (spotifyDb?.tracksLookup?.[k]?.uri) {
                    trackUri = spotifyDb.tracksLookup[k].uri;
                } else if (unifiedDb?.tracksLookup?.[k]?.uri) {
                    trackUri = unifiedDb.tracksLookup[k].uri;
                }
            }

            // 2. Si sigue sin URI, buscar en la API de Spotify
            if (!trackUri || !trackUri.startsWith('spotify:track:')) {
                try {
                    const cleanTitle = (t.name || '')
                        .replace(/\(feat\..*?\)/gi, '')
                        .replace(/\[feat\..*?\]/gi, '')
                        .replace(/\(with.*?\)/gi, '')
                        .replace(/- .*?remaster.*?/gi, '')
                        .trim();
                    const tArtist = (t.artist || '').trim();

                    let sRes = await spotifyFetch(`search?type=track&limit=1&q=${encodeURIComponent(`${cleanTitle} ${tArtist}`)}`);
                    let foundUri = sRes?.tracks?.items?.[0]?.uri;
                    if (!foundUri) {
                        sRes = await spotifyFetch(`search?type=track&limit=1&q=${encodeURIComponent(`track:${cleanTitle} artist:${tArtist}`)}`);
                        foundUri = sRes?.tracks?.items?.[0]?.uri;
                    }
                    if (!foundUri) {
                        sRes = await spotifyFetch(`search?type=track&limit=1&q=${encodeURIComponent(`${t.name} ${tArtist}`)}`);
                        foundUri = sRes?.tracks?.items?.[0]?.uri;
                    }
                    if (foundUri) trackUri = foundUri;
                } catch (e) {
                    console.warn('Error resolviendo URI en Spotify:', t.name, e);
                }
            }

            if (trackUri && trackUri.startsWith('spotify:track:')) {
                urisToAdd.push(trackUri);
            }
        }

        let tracksAddedCount = 0;
        if (urisToAdd.length > 0) {
            for (let i = 0; i < urisToAdd.length; i += 100) {
                const chunk = urisToAdd.slice(i, i + 100);
                let addRes = await spotifyFetch(`playlists/${createRes.id}/tracks`, {
                    method: 'POST',
                    body: JSON.stringify({ uris: chunk })
                });

                if (!addRes) {
                    const queryUris = encodeURIComponent(chunk.join(','));
                    addRes = await spotifyFetch(`playlists/${createRes.id}/tracks?uris=${queryUris}`, {
                        method: 'POST'
                    });
                }

                if (addRes) tracksAddedCount += chunk.length;
            }
        }

        if (tracksAddedCount > 0) {
            alert(`¡Playlist "${payload.name}" creada con éxito en tu Spotify con ${tracksAddedCount} canciones!`);
        } else {
            alert(`Playlist "${payload.name}" creada en Spotify, pero hubo un problema al sincronizar las canciones.\n\nTip: Si tus permisos de Spotify son antiguos, cierra sesión y vuelve a iniciar sesión en Spotify para otorgar permisos de playlist.`);
        }

        if (createRes.external_urls?.spotify) {
            window.open(createRes.external_urls.spotify, '_blank');
        }
    } catch (err) {
        console.error(err);
        alert(err?.message || 'Ocurrió un error al crear la playlist en Spotify.');
    }
}

function clearCuratorSelection() {
    if (curatorSelectedTracks.length === 0) return;
    if (!confirm('¿Deseas vaciar tu tracklist actual y regresar las canciones a la lista de candidatas?')) return;
    curatorSelectedTracks = [];
    renderCuratorView();
    markCuratorDraftChanged();
}

async function exportCuratorYouTubeMusic() {
    if (curatorSelectedTracks.length === 0) {
        alert('No hay canciones en la selección actual para exportar a YouTube Music.');
        return;
    }

    const cleanList = curatorSelectedTracks.map(t => `${t.artist} - ${t.name}`).join('\n');
    try {
        await navigator.clipboard.writeText(cleanList);
    } catch (e) {
        // Fallback
    }

    const firstTrackQuery = encodeURIComponent(`${curatorSelectedTracks[0].name} ${curatorSelectedTracks[0].artist}`);
    const ytMusicUrl = `https://music.youtube.com/search?q=${firstTrackQuery}`;

    const msg = `🎵 Lista de ${curatorSelectedTracks.length} canciones copiada al portapapeles en formato "Artista - Canción".\n\nIdeal para importar en TuneMyMusic, Soundiiz o buscar en YouTube Music.\n\n¿Deseas abrir YouTube Music en una nueva pestaña?`;
    if (confirm(msg)) {
        window.open(ytMusicUrl, '_blank');
    }
}

window.clearCuratorSelection = clearCuratorSelection;
window.exportCuratorYouTubeMusic = exportCuratorYouTubeMusic;

// ====================================================
// PERSISTENCIA EN LA NUBE: SUPABASE (Central-de-estudio)
// (Constantes SUPABASE inicializadas en cabecera para prevenir TDZ)
// ====================================================

let cloudAutoSync = localStorage.getItem(CLOUD_AUTOSYNC_KEY) !== 'false';
let cloudDebounceTimer = null;
let isCloudSyncing = false;

function updateCloudUI(status = 'active', customMsg = '') {
    const lastSync = localStorage.getItem(CLOUD_LAST_SYNC_KEY);

    if (gdriveAutosyncToggle) {
        gdriveAutosyncToggle.checked = cloudAutoSync;
    }

    if (drawerGdriveStatus) {
        drawerGdriveStatus.textContent = status === 'syncing' ? 'Sincronizando...' : 'Supabase Activo';
        drawerGdriveStatus.style.background = 'rgba(16, 185, 129, 0.15)';
        drawerGdriveStatus.style.color = '#10b981';
    }

    if (curatorCloudLabel) {
        curatorCloudLabel.textContent = customMsg || (status === 'syncing' ? 'Guardando...' : 'Nube Activa');
    }

    if (gdriveStatusTitle) {
        gdriveStatusTitle.textContent = status === 'syncing' ? 'Sincronizando con Supabase...' : 'Conectado a Central-de-estudio';
    }

    if (gdriveStatusDesc) {
        gdriveStatusDesc.textContent = customMsg || (lastSync
            ? `Último respaldo: ${new Date(lastSync).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}`
            : 'Base de datos PostgreSQL lista para respaldar tus selecciones.');
    }

    if (gdriveSyncBadge) {
        gdriveSyncBadge.textContent = status === 'syncing' ? 'GUARDANDO...' : 'EN LÍNEA';
        gdriveSyncBadge.style.color = status === 'syncing' ? '#38bdf8' : '#10b981';
        gdriveSyncBadge.style.background = status === 'syncing' ? 'rgba(56, 189, 248, 0.15)' : 'rgba(16, 185, 129, 0.15)';
        gdriveSyncBadge.style.borderColor = status === 'syncing' ? 'rgba(56, 189, 248, 0.3)' : 'rgba(16, 185, 129, 0.3)';
    }

    if (btnGdriveUpload) btnGdriveUpload.disabled = isCloudSyncing;
    if (btnGdriveDownload) btnGdriveDownload.disabled = isCloudSyncing;
}

function showCloudAlert(message, type = 'info') {
    if (!gdriveAlert) return;
    gdriveAlert.className = `alert alert-${type} py-1.5 px-2.5 small mt-3 mb-0`;
    gdriveAlert.innerHTML = message;
    gdriveAlert.classList.remove('d-none');
    setTimeout(() => {
        gdriveAlert.classList.add('d-none');
    }, 4500);
}

async function openGoogleDriveModal() {
    updateCloudUI('active');
    const clientInput = document.getElementById('gdrive-client-id-input');
    const savedCid = localStorage.getItem('tunetracker_gdrive_client_id') || '';
    if (clientInput && savedCid) clientInput.value = savedCid;

    const passWrap = document.getElementById('import-owner-pass-wrap');
    if (passWrap) {
        try {
            const r = await fetch('/api/auth/owner-session', { cache: 'no-store' });
            const d = r.ok ? await r.json() : { authenticated: false };
            passWrap.classList.toggle('d-none', Boolean(d.authenticated && d.isOwner));
        } catch {
            passWrap.classList.remove('d-none');
        }
    }

    const modal = bootstrap.Modal.getOrCreateInstance(gdriveModalEl);
    modal.show();
}

async function promptAndSaveCuratorToCloud() {
    if (isCloudSyncing) return;
    const sel = getSelectedCuratorCycleParts();
    const year = sel.year || curatorCurrentCycleInfo.year || '';
    const half = sel.half || curatorCurrentCycleInfo.half || '';
    if (!year || !half) {
        alert('Selecciona primero un ciclo antes de guardar en Molva.');
        return;
    }
    if (!Array.isArray(curatorSelectedTracks) || curatorSelectedTracks.length === 0) {
        alert('Agrega al menos una canción a Mi Tracklist antes de guardar en Molva.');
        return;
    }

    const halfLabel = half === '1' ? '1ra Mitad' : '2da Mitad';
    const isUpdating = Boolean(curatorActiveRegisteredPlaylistId);
    let finalName = (curatorPlaylistName?.value || '').trim();
    if (!finalName) {
        const enteredName = prompt(
            isUpdating ? 'Nombre para actualizar este tracklist en Molva:' : 'Nombre para guardar este tracklist en Molva:',
            `Top ${year} - ${halfLabel}`
        );
        if (enteredName === null) return;
        finalName = enteredName.trim() || `Top ${year} - ${halfLabel}`;
        if (curatorPlaylistName) curatorPlaylistName.value = finalName;
    } else {
        const actionVerb = isUpdating ? 'Actualizar' : 'Guardar';
        if (!confirm(`¿${actionVerb} "${finalName}" (${year} · ${halfLabel}, ${curatorSelectedTracks.length} canciones) en Molva?`)) {
            return;
        }
    }

    writeStoredCuratorPlaylistName(finalName, year, half);
    await saveToCloudDatabase(false, finalName);
}

async function saveToCloudDatabase(isSilent = false, customName = '') {
    if (isCloudSyncing) return false;
    try {
        isCloudSyncing = true;
        updateCuratorDraftStatusUI();
        updateCloudUI('syncing', 'Guardando...');

        const sel = getSelectedCuratorCycleParts();
        const cycleYear = curatorCurrentCycleInfo.year || sel.year || '';
        const cycleHalf = curatorCurrentCycleInfo.half || sel.half || '';
        const playlistName = (customName || curatorPlaylistName?.value || readStoredCuratorPlaylistName(cycleYear, cycleHalf)).trim() || (cycleYear ? `Top ${cycleYear} - ${cycleHalf === '1' ? '1ra Mitad' : '2da Mitad'}` : 'Mi Tracklist');
        writeStoredCuratorPlaylistName(playlistName, cycleYear, cycleHalf);
        if (curatorPlaylistName && !curatorPlaylistName.value) curatorPlaylistName.value = playlistName;

        const rowId = cycleYear && cycleHalf ? `cycle-${cycleYear}-${cycleHalf}` : 'default';

        const payload = {
            id: rowId,
            user_id: 'Vrak_23',
            cycle_year: cycleYear,
            cycle_half: cycleHalf,
            target_count: parseInt(curatorTargetCount?.value || '25', 10),
            selected_tracks: curatorSelectedTracks || [],
            honorable_mentions: window.curatorHonorableTracks || [],
            year_favorites: window.curatorYearFavorites || [],
            settings: {
                excludePast: curatorExcludePast ? curatorExcludePast.checked : true,
                playlist_name: playlistName
            },
            updated_at: new Date().toISOString()
        };

        let savedOk = false;
        let errTxt = '';
        try {
            const apiRes = await fetch('/api/curator/molva', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            savedOk = Boolean(apiRes && apiRes.ok);
            if (!savedOk) errTxt = await apiRes.text();
        } catch {}

        if (!savedOk) {
            const res = await fetch(SUPABASE_REST_URL, {
                method: 'POST',
                headers: {
                    'apikey': SUPABASE_ANON_KEY,
                    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                    'Content-Type': 'application/json',
                    'Prefer': 'resolution=merge-duplicates'
                },
                body: JSON.stringify(payload)
            });
            savedOk = Boolean(res && res.ok);
            if (!savedOk) errTxt = await res.text();
        }

        if (savedOk) {
            const nowIso = new Date().toISOString();
            localStorage.setItem(CLOUD_LAST_SYNC_KEY, nowIso);
            curatorActiveRegisteredPlaylistId = rowId;
            await loadUsedPlaylistTracksFromSupabase(true).catch(() => {});
            renderCuratorCyclesOverview();
            updateCloudUI('active', 'Nube Sincronizada');
            if (!isSilent) {
                showCloudAlert(`¡Guardado exitoso en Molva! "${playlistName}" (${payload.selected_tracks.length} canciones sincronizadas)`, 'success');
                if (typeof showEngagementToast === 'function') showEngagementToast('<i class="fa-solid fa-cloud-arrow-up text-success"></i>', 'Publicado en Molva', `Se guardó "${playlistName}" (${cycleYear}-${cycleHalf}) con ${payload.selected_tracks.length} canciones.`);
            }
            return true;
        } else {
            console.error('Error guardando en Supabase:', errTxt);
            if (!isSilent) {
                showCloudAlert('Error al guardar en Supabase. Revisa la consola.', 'danger');
            }
        }
    } catch (err) {
        console.error('Error saveToCloudDatabase:', err);
        if (!isSilent) {
            showCloudAlert('Error al conectar con Supabase. <button class="btn btn-sm btn-link text-danger p-0 ms-2 fw-bold text-decoration-underline" onclick="saveToCloudDatabase(false)"><i class="fa-solid fa-rotate-right me-1"></i>Reintentar</button>', 'danger');
        }
    } finally {
        isCloudSyncing = false;
        updateCuratorDraftStatusUI();
        setTimeout(() => updateCloudUI('active'), 2000);
    }
    return false;
}

async function loadFromCloudDatabase() {
    if (isCloudSyncing) return false;
    try {
        isCloudSyncing = true;
        updateCloudUI('syncing', 'Cargando...');

        const res = await fetch(`${SUPABASE_REST_URL}?id=eq.default&select=*`, {
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            }
        });

        if (res.ok) {
            const data = await res.json();
            const row = Array.isArray(data) ? data[0] : data;
            if (row && Array.isArray(row.selected_tracks) && row.selected_tracks.length > 0) {
                curatorSelectedTracks = row.selected_tracks;
                if (row.cycle_year && row.cycle_half) {
                    setSelectedCuratorCycleParts(row.cycle_year, row.cycle_half);
                }
                if (row.target_count && curatorTargetCount) {
                    curatorTargetCount.value = Math.max(5, Math.min(50, parseInt(row.target_count, 10) || 25));
                    syncCuratorTargetStepperButtons();
                }
                if (row.settings && row.settings.excludePast !== undefined && curatorExcludePast) {
                    curatorExcludePast.checked = row.settings.excludePast;
                }

                const savedName = row.settings?.playlist_name || row.playlist_name || row.name || '';
                if (savedName) {
                    if (curatorPlaylistName) curatorPlaylistName.value = savedName;
                    writeStoredCuratorPlaylistName(savedName, row.cycle_year, row.cycle_half);
                }

                curatorCurrentCycleInfo.year = row.cycle_year || '';
                curatorCurrentCycleInfo.half = row.cycle_half || '';
                curatorCurrentCycleInfo.periodStr = row.cycle_year && row.cycle_half
                    ? (row.cycle_half === '1' ? `1 Ene — 20 May ${row.cycle_year}` : `1 Jun — 20 Nov ${row.cycle_year}`)
                    : 'Sin periodo seleccionado';

                if (row.cycle_year && row.cycle_half) {
                    syncCuratorCycleSelectors();
                    await loadCuratorCandidates(false, true);
                } else {
                    renderCuratorView();
                }

                const nowIso = new Date().toISOString();
                localStorage.setItem(CLOUD_LAST_SYNC_KEY, nowIso);
                updateCloudUI('active', 'Nube Sincronizada');
                const displayName = savedName ? `"${savedName}"` : `${curatorSelectedTracks.length} canciones`;
                showCloudAlert(`¡Restaurado ${displayName} (${curatorSelectedTracks.length} canciones) desde Supabase!`, 'success');
                if (typeof showEngagementToast === 'function') showEngagementToast('<i class="fa-solid fa-cloud-arrow-down text-info"></i>', 'Datos Restaurados', `Se restauró ${displayName} y tus ajustes desde la nube.`);
                return true;
            } else {
                showCloudAlert('No hay canciones guardadas aún en la base de datos.', 'warning');
                if (typeof showEngagementToast === 'function') showEngagementToast('<i class="fa-solid fa-circle-info text-warning"></i>', 'Sin Selección Previa', 'No se encontró selección curada previa en la nube.');
            }
        } else {
            showCloudAlert('Error al consultar datos en Supabase.', 'danger');
        }
    } catch (err) {
        console.error('Error loadFromCloudDatabase:', err);
        showCloudAlert('Error al consultar Supabase. <button class="btn btn-sm btn-link text-danger p-0 ms-2 fw-bold text-decoration-underline" onclick="loadFromCloudDatabase()"><i class="fa-solid fa-rotate-right me-1"></i>Reintentar</button>', 'danger');
    } finally {
        isCloudSyncing = false;
        setTimeout(() => updateCloudUI('active'), 1500);
    }
    return false;
}

function triggerGoogleDriveAutoSync() {
    // Ya no sobrescribe automáticamente spotitracker_curator (Molva);
    // los cambios se gestionan como borrador en spotitracker_profile.
    markCuratorDraftChanged();
}

async function ensureOwnerCookieSessionForImport() {
    const checkRes = await fetch('/api/auth/owner-session', { cache: 'no-store' });
    const checkData = checkRes.ok ? await checkRes.json() : { authenticated: false };
    if (checkData.authenticated && checkData.isOwner) return true;

    const passWrap = document.getElementById('import-owner-pass-wrap');
    const passInput = document.getElementById('import-owner-password-input');
    if (passWrap) passWrap.classList.remove('d-none');

    const password = passInput?.value || '';
    if (!password) {
        if (passInput) passInput.focus();
        throw new Error('Ingresa tu contraseña de administrador (vrak) para autorizar la subida.');
    }

    const authUser = getCurrentAuthUser();
    const username = authUser?.username || 'Vrak';
    const loginRes = await fetch('/api/auth/owner-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
    });
    const loginData = await loginRes.json().catch(() => ({}));
    if (!loginRes.ok || !loginData.ok) {
        throw new Error(loginData.error || 'Contraseña incorrecta.');
    }
    if (passWrap) passWrap.classList.add('d-none');
    if (passInput) passInput.value = '';
    return true;
}

async function handleHistoryImportUpload() {
    const fileInput = document.getElementById('import-history-file-input');
    const statusEl = document.getElementById('import-history-status');
    const btn = document.getElementById('btn-import-history-upload');
    const files = Array.from(fileInput?.files || []);

    const setStatus = (msg, cls = 'text-secondary') => {
        if (!statusEl) return;
        statusEl.className = `small ${cls}`;
        statusEl.textContent = msg;
        statusEl.classList.remove('d-none');
    };

    if (files.length === 0) {
        setStatus('Selecciona al menos un archivo .csv o .json primero.', 'text-warning');
        return;
    }

    if (btn) btn.disabled = true;
    try {
        await ensureOwnerCookieSessionForImport();
        setStatus('Leyendo y validando archivos...', 'text-info');

        const parser = window.TuneTrackerStats?.parseImportedHistoryText;
        if (!parser) throw new Error('StatsEngine no está cargado.');

        let parsedAll = [];
        for (const f of files) {
            const text = await f.text();
            const items = parser(text, { userId: SPOTIFY_OWNER_USER_ID, minMs: 30000 });
            parsedAll.push(...items);
        }

        const deduped = window.TuneTrackerStats.dedupeListenEvents(parsedAll, 60);
        if (deduped.length === 0) {
            setStatus('No se encontraron reproducciones válidas en el archivo.', 'text-warning');
            return;
        }

        const totalBatches = Math.ceil(deduped.length / 250);
        let insertedTotal = 0;
        for (let b = 0; b < totalBatches; b++) {
            const chunk = deduped.slice(b * 250, (b + 1) * 250);
            setStatus(`Subiendo lote ${b + 1}/${totalBatches} (${chunk.length} streams)...`, 'text-info');
            const res = await fetch('/api/import-listens', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ listens: chunk })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
                throw new Error(data.error || `Error HTTP ${res.status}`);
            }
            insertedTotal += Number(data.inserted || 0);
        }

        setStatus(`Listo: ${deduped.length} leídos, ${insertedTotal} nuevos guardados en Supabase.`, 'text-success');
        if (fileInput) fileInput.value = '';
        await fetchLastFmDelta(true);
        updateStatStrip();
        loadStats(true);
        if (typeof showEngagementToast === 'function') {
            showEngagementToast('<i class="fa-solid fa-database text-success"></i>', 'Historial Importado', `Se añadieron ${insertedTotal} streams a Supabase.`);
        }
    } catch (err) {
        console.error('Error importando historial:', err);
        setStatus(err.message || 'Error al importar historial.', 'text-danger');
    } finally {
        if (btn) btn.disabled = false;
    }
}
window.handleHistoryImportUpload = handleHistoryImportUpload;

async function copyLastFmWebExtractorSnippet() {
    const snippet = `(async()=>{const u='Vrak_23',f='2026-10-16',t='2026-11-30',out=[];for(let p=1;p<=200;p++){const r=await fetch('https://www.last.fm/user/'+u+'/library?from='+f+'&to='+t+'&page='+p);const h=await r.text();const d=new DOMParser().parseFromString(h,'text/html');const rows=[...d.querySelectorAll('tr.chartlist-row')];if(!rows.length)break;rows.forEach(tr=>{const name=tr.getAttribute('data-track-name')||tr.querySelector('.chartlist-name a')?.textContent?.trim();const artist=tr.getAttribute('data-artist-name')||tr.querySelector('.chartlist-artist a')?.textContent?.trim();const ts=tr.querySelector('.chartlist-timestamp span')?.getAttribute('title')||'';if(name&&artist&&ts)out.push({track_name:name,artist_name:artist,played_at:ts.replace(/^[A-Za-z]+\\s+/,'')});});if(!d.querySelector('.pagination-next a'))break;}const b=new Blob([JSON.stringify(out,null,2)],{type:'application/json'});const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download='lastfm_oct_nov_2026.json';a.click();console.log('Exportados:',out.length);})();`;
    try {
        await navigator.clipboard.writeText(snippet);
        showCloudAlert('Snippet copiado. Ábrelo en F12 → Consola dentro de <strong>last.fm/user/Vrak_23/library</strong> y descargará <code>lastfm_oct_nov_2026.json</code> para subirlo aquí.', 'info');
    } catch {
        prompt('Copia este código y ejecútalo en la consola de last.fm/user/Vrak_23/library:', snippet);
    }
}
window.copyLastFmWebExtractorSnippet = copyLastFmWebExtractorSnippet;

async function buildFullPortableBackupPayload() {
    const listens = await fetchSupabaseListensSince('2020-01-01T00:00:00Z', 50);
    return {
        app: 'Tune-Tracker',
        version: 2,
        exported_at: new Date().toISOString(),
        user_id: SPOTIFY_OWNER_USER_ID,
        total_live_listens: listens.length,
        listens,
        curator: {
            playlist_name: (curatorPlaylistName?.value || readStoredCuratorPlaylistName(curatorCurrentCycleInfo?.year, curatorCurrentCycleInfo?.half)).trim(),
            cycle_year: curatorCurrentCycleInfo?.year || '',
            cycle_half: curatorCurrentCycleInfo?.half || '',
            selected_tracks: curatorSelectedTracks || []
        },
        stream_overrides: typeof getCustomStreamOverrides === 'function' ? getCustomStreamOverrides() : {}
    };
}

async function exportFullCloudBackupJson() {
    try {
        updateCloudUI('syncing', 'Generando respaldo completo...');
        const payload = await buildFullPortableBackupPayload();
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `tunetracker_backup_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showCloudAlert(`Respaldo generado (${payload.total_live_listens} streams vivos). Listo para guardar en Google Drive.`, 'success');
    } catch (err) {
        showCloudAlert('Error generando respaldo: ' + err.message, 'danger');
    } finally {
        updateCloudUI('active');
    }
}
window.exportFullCloudBackupJson = exportFullCloudBackupJson;

let gdriveAccessToken = null;

async function ensureDriveBackupFolder(accessToken) {
    const q = encodeURIComponent("name = 'Tune-Tracker Backups' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    const listRes = await fetch(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!listRes.ok) throw new Error(`Drive search HTTP ${listRes.status}`);
    const listData = await listRes.json();
    if (listData.files?.[0]?.id) return listData.files[0].id;

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            name: 'Tune-Tracker Backups',
            mimeType: 'application/vnd.google-apps.folder'
        })
    });
    if (!createRes.ok) throw new Error(`No se pudo crear carpeta en Drive (${createRes.status})`);
    const created = await createRes.json();
    return created.id;
}

async function uploadBackupPayloadToGoogleDrive(accessToken, payload) {
    const folderId = await ensureDriveBackupFolder(accessToken);
    const filename = `tunetracker_backup_${new Date().toISOString().slice(0, 10)}.json`;
    const metadata = { name: filename, parents: [folderId], mimeType: 'application/json' };
    const boundary = 'tunetracker_drive_boundary_' + Date.now();
    const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(payload)}\r\n` +
        `--${boundary}--`;

    const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body
    });
    if (!uploadRes.ok) {
        const errText = await uploadRes.text();
        throw new Error(`Error subiendo a Drive (${uploadRes.status}): ${errText}`);
    }
    return await uploadRes.json();
}

function connectGoogleDriveDirect() {
    const inputEl = document.getElementById('gdrive-client-id-input');
    const clientId = (inputEl?.value || localStorage.getItem('tunetracker_gdrive_client_id') || '').trim();
    if (!clientId) {
        showCloudAlert('Ingresa primero tu Google OAuth Client ID (.apps.googleusercontent.com).', 'warning');
        return;
    }
    localStorage.setItem('tunetracker_gdrive_client_id', clientId);

    if (!window.google?.accounts?.oauth2) {
        showCloudAlert('Google Identity Services aún está cargando. Espera 2 segundos o usa "Descargar Backup Completo".', 'warning');
        return;
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'https://www.googleapis.com/auth/drive.file',
        callback: async (resp) => {
            if (resp?.error || !resp?.access_token) {
                showCloudAlert('Autorización de Google Drive cancelada o fallida.', 'danger');
                return;
            }
            gdriveAccessToken = resp.access_token;
            const logoutBtn = document.getElementById('btn-gdrive-logout');
            if (logoutBtn) logoutBtn.classList.remove('d-none');
            try {
                updateCloudUI('syncing', 'Subiendo a Google Drive...');
                const payload = await buildFullPortableBackupPayload();
                const fileMeta = await uploadBackupPayloadToGoogleDrive(gdriveAccessToken, payload);
                localStorage.setItem(CLOUD_LAST_SYNC_KEY, new Date().toISOString());
                showCloudAlert(`¡Respaldo subido a Google Drive (${fileMeta.name}, ${payload.total_live_listens} streams)!`, 'success');
            } catch (err) {
                showCloudAlert(err.message, 'danger');
            } finally {
                updateCloudUI('active');
            }
        }
    });
    tokenClient.requestAccessToken({ prompt: gdriveAccessToken ? '' : 'consent' });
}
window.connectGoogleDriveDirect = connectGoogleDriveDirect;

function disconnectGoogleDriveDirect() {
    if (gdriveAccessToken && window.google?.accounts?.oauth2) {
        try { window.google.accounts.oauth2.revoke(gdriveAccessToken, () => {}); } catch {}
    }
    gdriveAccessToken = null;
    const logoutBtn = document.getElementById('btn-gdrive-logout');
    if (logoutBtn) logoutBtn.classList.add('d-none');
    showCloudAlert('Sesión de Google Drive desconectada.', 'info');
}
window.disconnectGoogleDriveDirect = disconnectGoogleDriveDirect;

// ----------------------------------------------------
// 6. CÁPSULA DEL TIEMPO ("ESTE MES EN LA HISTORIA")
// ----------------------------------------------------
let currentCapsuleYear = null;

async function openCapsuleModal() {
    const modalEl = document.getElementById('capsuleModal');
    if (!modalEl) return;

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const [db] = await Promise.all([
        getActiveDatabase(),
        typeof fetchLastFmDelta === 'function' ? fetchLastFmDelta() : Promise.resolve()
    ]);
    if (!db || !db.yearlyTops) return;

    initCapsuleView(db);
}

function initCapsuleView(db) {
    const nav = document.getElementById('capsule-years-nav');
    const content = document.getElementById('capsule-content-area');
    if (!nav || !content) return;

    const now = new Date();
    const curYearNum = now.getFullYear();
    const curYearStr = String(curYearNum);
    const curMonthNum = now.getMonth() + 1;
    const curMonthKey = String(curMonthNum);
    const monthName = MONTH_NAMES[curMonthNum - 1] || 'este mes';

    const allYears = window.TuneTrackerStats
        ? window.TuneTrackerStats.getAvailableYears(db, lastFmRecentDelta, now)
        : ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019'];

    const availableYears = allYears.filter(y => {
        if (db.yearlyTops?.[y]?.months?.[curMonthKey]) return true;
        if (window.TuneTrackerStats) {
            const st = window.TuneTrackerStats.computeRangeStats({
                db,
                liveTracks: lastFmRecentDelta,
                source: 'unified',
                range: `month-${y}-${curMonthKey}`,
                isOwner: isAppOwner()
            });
            return st.plays > 0;
        }
        return false;
    });

    if (availableYears.length === 0) {
        content.innerHTML = `<div class="text-center py-4 text-secondary">No se encontraron registros de ${monthName} en años anteriores.</div>`;
        return;
    }

    if (!currentCapsuleYear || !availableYears.includes(currentCapsuleYear)) {
        currentCapsuleYear = availableYears.find(y => y !== curYearStr) || availableYears[0];
    }

    nav.innerHTML = availableYears.map(y => {
        const isActive = y === currentCapsuleYear;
        const diff = curYearNum - parseInt(y, 10);
        const subLabel = diff === 0 ? 'En vivo' : (diff === 1 ? 'Hace 1 año' : `Hace ${diff} años`);
        return `
            <button type="button" class="btn btn-sm ${isActive ? 'btn-brand fw-bold' : 'btn-outline-secondary text-secondary'} rounded-pill px-3 py-1 flex-shrink-0" onclick="selectCapsuleYear('${y}')" style="font-size: 0.76rem;">
                ${y} <span class="opacity-75" style="font-size: 0.65rem;">(${subLabel})</span>
            </button>
        `;
    }).join('');

    renderCapsuleContent(db, currentCapsuleYear, curMonthKey, monthName);
}

async function selectCapsuleYear(year) {
    currentCapsuleYear = year;
    const db = await getActiveDatabase();
    if (db) initCapsuleView(db);
}

function renderCapsuleContent(db, year, monthKey, monthName) {
    const content = document.getElementById('capsule-content-area');
    if (!content) return;

    const merged = window.TuneTrackerStats
        ? window.TuneTrackerStats.computeRangeStats({
            db,
            liveTracks: lastFmRecentDelta,
            source: 'unified',
            range: `month-${year}-${monthKey}`,
            isOwner: isAppOwner()
        })
        : null;

    const monthData = db.yearlyTops[year]?.months?.[monthKey];
    const topTracks = ((merged?.tracks?.length ? merged.tracks : monthData?.tracks) || []).slice(0, 10);
    const topArtist = ((merged?.artists?.length ? merged.artists : monthData?.artists) || [])[0];
    const plays = merged ? merged.plays : (monthData?.plays || topTracks.reduce((acc, t) => acc + (t.plays || 0), 0));

    if (!monthData && !plays) {
        content.innerHTML = `<div class="text-center py-4 text-secondary">Sin datos para ${monthName} ${year}.</div>`;
        return;
    }

    const artKey = topArtist ? `artist::${normalizeKey(topArtist.name)}::` : '';
    const topArtistCover = artCache[artKey] || '/logo.png';

    content.innerHTML = `
        <div class="p-3 rounded-3 mb-3 border border-info border-opacity-20" style="background: rgba(6, 182, 212, 0.08);">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <span class="fw-bold text-white fs-6"><i class="fa-solid fa-calendar-check text-info me-1.5"></i> ${monthName} de ${year}</span>
                <span class="badge rounded-pill px-2.5 py-1 fw-bold" style="background: rgba(6, 182, 212, 0.15) !important; color: #22d3ee !important; border: 1px solid rgba(6, 182, 212, 0.35) !important; font-size: 0.74rem;">
                    <i class="fa-solid fa-headphones me-1"></i> ${formatNumber(plays)} reproducciones
                </span>
            </div>
            ${topArtist ? `
                <div class="d-flex align-items-center gap-2.5 pt-1">
                    <img id="capsule-top-art-img" src="${topArtistCover}" class="rounded-circle border border-info border-opacity-40" style="width: 44px; height: 44px; object-fit: cover;" onerror="safeAvatarError(this)">
                    <div class="overflow-hidden">
                        <small class="text-secondary d-block" style="font-size: 0.68rem;">Artista más escuchado de esa época:</small>
                        <strong class="text-white text-truncate d-block" style="font-size: 0.88rem;">${topArtist.name}</strong>
                    </div>
                </div>
            ` : ''}
        </div>

        <div class="d-flex align-items-center justify-content-between mb-2">
            <span class="fw-bold text-white" style="font-size: 0.78rem;"><i class="fa-solid fa-list-ol text-primary me-1"></i> Canciones que no parabas de escuchar</span>
            <small class="text-secondary" style="font-size: 0.7rem;">Top 10 de esa época</small>
        </div>

        <div class="d-flex flex-column gap-1.5" style="max-height: 280px; overflow-y: auto;">
            ${topTracks.map((t, idx) => {
                const safeName = (t.name || '').replace(/'/g, "\\'");
                const safeArtist = (t.artist || '').replace(/'/g, "\\'");
                const tArtKey = `track::${normalizeKey(t.name)}::${normalizeKey(t.artist || '')}`;
                const cover = artCache[tArtKey] || '/logo.png';
                const imgId = `capsule-trk-img-${idx}`;
                return `
                    <div class="card-uniform p-1.5 px-2.5 cursor-pointer" onclick="showItemStats('track', '${safeName}', '${safeArtist}')" style="min-height: 42px;">
                        <span class="card-rank text-muted" style="width: 22px;">#${idx + 1}</span>
                        <img id="${imgId}" src="${cover}" class="rounded flex-shrink-0" style="width: 34px; height: 34px; object-fit: cover;" onerror="safeImgError(this)">
                        <div class="overflow-hidden flex-grow-1">
                            <div class="fw-bold text-white text-truncate" style="font-size: 0.78rem;">${t.name}</div>
                            <small class="text-secondary text-truncate d-block" style="font-size: 0.68rem;">${t.artist}</small>
                        </div>
                        <span class="badge bg-secondary bg-opacity-25 text-white flex-shrink-0" style="font-size: 0.68rem;">${t.plays} reps</span>
                    </div>
                `;
            }).join('')}
        </div>
    `;

    if (topArtist && !artCache[artKey]) {
        resolveSpotifyArtwork(topArtist.name, '', 'artist', 'capsule-top-art-img');
    }
    topTracks.forEach((t, idx) => {
        const tArtKey = `track::${normalizeKey(t.name)}::${normalizeKey(t.artist || '')}`;
        if (!artCache[tArtKey]) {
            resolveSpotifyArtwork(t.name, t.artist || '', 'track', `capsule-trk-img-${idx}`);
        }
    });
}

// ----------------------------------------------------
// 7. TRIVIA MUSICAL PERSONAL (QUIZ INTERACTIVO)
// ----------------------------------------------------
let triviaCurrentQuestions = [];
let triviaCurrentIndex = 0;
let triviaScore = 0;

async function openTriviaModal() {
    const modalEl = document.getElementById('triviaModal');
    if (!modalEl) return;

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const db = await getActiveDatabase();
    if (!db) return;

    startTriviaGame(db);
}

function startTriviaGame(db) {
    triviaCurrentQuestions = generateTriviaQuestions(db);
    triviaCurrentIndex = 0;
    triviaScore = 0;
    renderTriviaQuestion();
}

function generateTriviaQuestions(db) {
    const questions = [];
    const allArtists = Object.values(db.artistsLookup || {}).filter(a => a.plays >= 30);
    const allTracks = Object.values(db.tracksLookup || {}).filter(t => t.plays >= 20);

    const years = ['2021', '2022', '2023', '2024'].filter(y => db.yearlyTops?.[y]?.tracks?.length > 3);
    if (years.length > 0) {
        const randY = years[Math.floor(Math.random() * years.length)];
        const correctTrack = db.yearlyTops[randY].tracks[0];
        const decoys = db.yearlyTops[randY].tracks.slice(1, 6).sort(() => 0.5 - Math.random()).slice(0, 3);
        const options = [correctTrack, ...decoys].sort(() => 0.5 - Math.random());
        questions.push({
            title: `¿Cuál fue tu canción #1 en todo el año ${randY}?`,
            correctIndex: options.indexOf(correctTrack),
            options: options.map(t => `${t.name} - ${t.artist}`),
            explanation: `Tu tema más escuchado en ${randY} fue "${correctTrack.name}" con ${correctTrack.plays} reproducciones.`
        });
    }

    if (allArtists.length >= 4) {
        const sampleArtists = [...allArtists].sort(() => 0.5 - Math.random()).slice(0, 4);
        sampleArtists.sort((a, b) => b.plays - a.plays);
        const correct = sampleArtists[0];
        const shuffled = [...sampleArtists].sort(() => 0.5 - Math.random());
        questions.push({
            title: `¿Cuál de estos artistas tiene MÁS reproducciones en tu historia?`,
            correctIndex: shuffled.indexOf(correct),
            options: shuffled.map(a => `${a.name}`),
            explanation: `¡${correct.name} lidera con ${formatNumber(correct.plays)} escuchas en tu biblioteca!`
        });
    }

    const discoverArtists = allArtists.filter(a => a.first && a.plays >= 50);
    if (discoverArtists.length > 0) {
        const art = discoverArtists[Math.floor(Math.random() * discoverArtists.length)];
        const correctYear = new Date(art.first).getFullYear().toString();
        const possibleYears = ['2019', '2020', '2021', '2022', '2023', '2024', '2025'].filter(y => y !== correctYear);
        const decoyYears = possibleYears.sort(() => 0.5 - Math.random()).slice(0, 3);
        const options = [correctYear, ...decoyYears].sort(() => 0.5 - Math.random());
        questions.push({
            title: `¿En qué año empezaste a escuchar a "${art.name}"?`,
            correctIndex: options.indexOf(correctYear),
            options: options,
            explanation: `Tu primer registro de ${art.name} fue en ${new Date(art.first).toLocaleDateString([], { month: 'long', year: 'numeric' })}.`
        });
    }

    const albumYears = ['2022', '2023', '2024'].filter(y => db.yearlyTops?.[y]?.albums?.length > 3);
    if (albumYears.length > 0) {
        const y = albumYears[Math.floor(Math.random() * albumYears.length)];
        const topAlb = db.yearlyTops[y].albums[0];
        const decoys = db.yearlyTops[y].albums.slice(1, 5).sort(() => 0.5 - Math.random()).slice(0, 3);
        const options = [topAlb, ...decoys].sort(() => 0.5 - Math.random());
        questions.push({
            title: `¿Cuál fue tu álbum estrella en ${y}?`,
            correctIndex: options.indexOf(topAlb),
            options: options.map(a => `${a.name} (${a.artist})`),
            explanation: `En ${y}, "${topAlb.name}" de ${topAlb.artist} fue tu álbum #1 con ${topAlb.plays} reproducciones.`
        });
    }

    if (allTracks.length >= 8) {
        const highPlays = [...allTracks].sort((a, b) => b.plays - a.plays).slice(5, 25).sort(() => 0.5 - Math.random())[0];
        const decoys = [...allTracks].filter(t => t.name !== highPlays.name).sort(() => 0.5 - Math.random()).slice(0, 3);
        const options = [highPlays, ...decoys].sort(() => 0.5 - Math.random());
        questions.push({
            title: `¿Cuál de estas canciones has reproducido más de ${Math.floor(highPlays.plays * 0.8)} veces?`,
            correctIndex: options.indexOf(highPlays),
            options: options.map(t => `${t.name} - ${t.artist}`),
            explanation: `"${highPlays.name}" acumula ${highPlays.plays} reproducciones en tu cuenta.`
        });
    }

    return questions.slice(0, 5);
}

function renderTriviaQuestion() {
    const body = document.getElementById('trivia-modal-body');
    if (!body) return;

    if (triviaCurrentIndex >= triviaCurrentQuestions.length) {
        renderTriviaResults();
        return;
    }

    const q = triviaCurrentQuestions[triviaCurrentIndex];
    const qNum = triviaCurrentIndex + 1;
    const totalQ = triviaCurrentQuestions.length;

    body.innerHTML = `
        <div class="d-flex align-items-center justify-content-between mb-3 text-secondary" style="font-size: 0.74rem;">
            <span><strong class="text-white">Pregunta ${qNum}</strong> de ${totalQ}</span>
            <span class="badge border border-primary border-opacity-30 text-white" style="background: rgba(168, 85, 247, 0.15);">Aciertos: ${triviaScore}</span>
        </div>

        <div class="progress mb-3" style="height: 4px; background: rgba(255,255,255,0.06); border-radius: 2px;">
            <div class="progress-bar bg-primary" style="width: ${(qNum / totalQ) * 100}%;"></div>
        </div>

        <h5 class="fw-bold text-white mb-3" style="font-size: 1.05rem; line-height: 1.4;">${q.title}</h5>

        <div class="d-flex flex-column gap-2 mb-3">
            ${q.options.map((opt, idx) => `
                <button type="button" class="btn btn-outline-secondary text-start text-white p-2.5 rounded-3 d-flex align-items-center justify-content-between trivia-opt-btn" onclick="handleTriviaAnswer(${idx})" style="background: rgba(255, 255, 255, 0.03); border-color: rgba(255, 255, 255, 0.1); font-size: 0.82rem; transition: all 0.15s ease;">
                    <span class="text-truncate">${opt}</span>
                    <i class="fa-regular fa-circle text-secondary fs-6 flex-shrink-0 ms-2"></i>
                </button>
            `).join('')}
        </div>

        <div id="trivia-feedback-box" class="d-none p-2.5 rounded-3 border mb-3" style="font-size: 0.76rem;"></div>
        <div id="trivia-next-container" class="d-none text-end">
            <button type="button" class="btn btn-sm btn-brand rounded-pill px-4 py-1.5 fw-semibold" onclick="advanceTriviaQuestion()" style="font-size: 0.8rem;">
                ${qNum === totalQ ? 'Ver Resultados' : 'Siguiente Pregunta'}
            </button>
        </div>
    `;
}

function handleTriviaAnswer(selectedIndex) {
    const q = triviaCurrentQuestions[triviaCurrentIndex];
    const buttons = document.querySelectorAll('.trivia-opt-btn');
    buttons.forEach(b => b.disabled = true);

    const isCorrect = selectedIndex === q.correctIndex;
    if (isCorrect) triviaScore++;

    const feedback = document.getElementById('trivia-feedback-box');
    const nextBtn = document.getElementById('trivia-next-container');

    buttons.forEach((b, idx) => {
        if (idx === q.correctIndex) {
            b.style.background = 'rgba(34, 197, 94, 0.2)';
            b.style.borderColor = '#22c55e';
            b.querySelector('i').className = 'fa-solid fa-circle-check text-success fs-6';
        } else if (idx === selectedIndex && !isCorrect) {
            b.style.background = 'rgba(239, 68, 68, 0.2)';
            b.style.borderColor = '#ef4444';
            b.querySelector('i').className = 'fa-solid fa-circle-xmark text-danger fs-6';
        }
    });

    if (feedback) {
        feedback.classList.remove('d-none');
        if (isCorrect) {
            feedback.style.background = 'rgba(34, 197, 94, 0.08)';
            feedback.style.borderColor = 'rgba(34, 197, 94, 0.3)';
            feedback.innerHTML = `<strong class="text-success"><i class="fa-solid fa-check me-1"></i> ¡Correcto!</strong> <span class="text-secondary">${q.explanation}</span>`;
        } else {
            feedback.style.background = 'rgba(239, 68, 68, 0.08)';
            feedback.style.borderColor = 'rgba(239, 68, 68, 0.3)';
            feedback.innerHTML = `<strong class="text-danger"><i class="fa-solid fa-xmark me-1"></i> Casi...</strong> <span class="text-secondary">${q.explanation}</span>`;
        }
    }

    if (nextBtn) nextBtn.classList.remove('d-none');
}

function advanceTriviaQuestion() {
    triviaCurrentIndex++;
    renderTriviaQuestion();
}

function renderTriviaResults() {
    const body = document.getElementById('trivia-modal-body');
    if (!body) return;

    let title = '';
    let icon = '';
    const total = triviaCurrentQuestions.length;

    if (triviaScore === total) {
        title = 'Dios de tu Propio Universo Musical';
        icon = 'fa-trophy text-warning';
    } else if (triviaScore >= 3) {
        title = 'Melómano Experto';
        icon = 'fa-fire text-primary';
    } else {
        title = 'Oyente Casual en Evolución';
        icon = 'fa-headphones text-info';
    }

    body.innerHTML = `
        <div class="text-center py-3">
            <div class="mb-3 d-inline-flex align-items-center justify-content-center" style="width: 76px; height: 76px; border-radius: 50%; background: linear-gradient(135deg, rgba(168, 85, 247, 0.2), rgba(234, 179, 8, 0.25)); border: 2px solid rgba(234, 179, 8, 0.5);">
                <i class="fa-solid ${icon} fs-1"></i>
            </div>
            <h4 class="fw-bold text-white mb-1">${title}</h4>
            <div class="text-secondary small mb-3">
                Acertaste <strong class="text-white">${triviaScore}</strong> de <strong class="text-white">${total}</strong> preguntas sobre tu propio historial.
            </div>

            <div class="p-3 rounded-3 mb-4 border border-secondary border-opacity-15 text-start" style="background: rgba(255, 255, 255, 0.02); font-size: 0.78rem;">
                <div class="text-white fw-semibold mb-1"><i class="fa-solid fa-sparkles text-warning me-1"></i> Resumen de la Partida</div>
                <div class="text-secondary">Tu memoria sonora refleja ${Math.round((triviaScore / total) * 100)}% de precisión con tus hábitos históricos registrados entre 2019 y 2026.</div>
            </div>

            <div class="d-flex align-items-center justify-content-center gap-2">
                <button type="button" class="btn btn-sm btn-brand rounded-pill px-4 py-1.5 fw-semibold" onclick="openTriviaModal()" style="font-size: 0.8rem;">
                    <i class="fa-solid fa-rotate me-1"></i> Jugar Otra Partida
                </button>
                <button type="button" class="btn btn-sm btn-outline-secondary rounded-pill px-3 py-1.5 text-white" data-bs-dismiss="modal" style="font-size: 0.8rem;">
                    Cerrar
                </button>
            </div>
        </div>
    `;

    if (triviaScore >= 3 && typeof confetti === 'function') {
        confetti({ particleCount: 70, spread: 70, origin: { y: 0.6 } });
    }
}

// ----------------------------------------------------
// 9. ICEBERG MUSICAL PERSONALIZADO
// ----------------------------------------------------
async function openIcebergModal() {
    const modalEl = document.getElementById('icebergModal');
    if (!modalEl) return;

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const db = await getActiveDatabase();
    if (!db || !db.artistsLookup) return;

    renderIcebergView(db);
}

function renderIcebergView(db) {
    const body = document.getElementById('iceberg-modal-body');
    if (!body) return;

    const all = Object.values(db.artistsLookup).sort((a, b) => b.plays - a.plays);

    const layer1 = all.filter(a => a.plays >= 400).slice(0, 12);
    const layer2 = all.filter(a => a.plays >= 150 && a.plays < 400).slice(0, 15);
    const layer3 = all.filter(a => a.plays >= 50 && a.plays < 150).slice(0, 18);
    const layer4 = all.filter(a => a.plays >= 15 && a.plays < 50).slice(0, 20);
    const layer5 = all.filter(a => a.plays < 15).slice(0, 20);

    const renderLayerBadges = (list) => {
        if (list.length === 0) return '<span class="text-muted small">Sin artistas en este estrato</span>';
        return list.map(a => `
            <span class="badge border border-white border-opacity-10 text-white rounded-pill px-2 py-1 cursor-pointer" onclick="showItemStats('artist', '${a.name.replace(/'/g, "\\'")}', '')" style="background: rgba(255,255,255,0.06); font-size: 0.7rem; transition: background 0.15s ease;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.18)'" onmouseout="this.style.backgroundColor='rgba(255,255,255,0.06)'">
                ${a.name} <strong class="text-warning opacity-75">${formatNumber(a.plays)}</strong>
            </span>
        `).join(' ');
    };

    body.innerHTML = `
        <div class="text-secondary small mb-3">
            Tus artistas clasificados en 5 estratos de profundidad marina. Haz clic en cualquiera para ver sus estadísticas:
        </div>

        <div class="d-flex flex-column gap-2">
            <!-- Nivel 1: Cielo / Punta del Iceberg -->
            <div class="p-3 rounded-3 border border-warning border-opacity-30" style="background: linear-gradient(135deg, rgba(245, 158, 11, 0.12), rgba(59, 130, 246, 0.15));">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-warning" style="font-size: 0.78rem;"><i class="fa-solid fa-sun me-1.5"></i> Nivel 1: Cielo / Élite Visible (+400 streams)</span>
                    <small class="text-secondary">${layer1.length} artistas</small>
                </div>
                <div class="d-flex flex-wrap gap-1.5">${renderLayerBadges(layer1)}</div>
            </div>

            <!-- Nivel 2: Superficie del Mar -->
            <div class="p-3 rounded-3 border border-info border-opacity-30" style="background: linear-gradient(135deg, rgba(6, 182, 212, 0.12), rgba(14, 116, 144, 0.2));">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-info" style="font-size: 0.78rem;"><i class="fa-solid fa-water me-1.5"></i> Nivel 2: Superficie (150 - 399 streams)</span>
                    <small class="text-secondary">${layer2.length} artistas</small>
                </div>
                <div class="d-flex flex-wrap gap-1.5">${renderLayerBadges(layer2)}</div>
            </div>

            <!-- Nivel 3: Aguas Medias -->
            <div class="p-3 rounded-3 border border-primary border-opacity-30" style="background: linear-gradient(135deg, rgba(59, 130, 246, 0.12), rgba(30, 58, 138, 0.25));">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-primary" style="font-size: 0.78rem;"><i class="fa-solid fa-fish me-1.5"></i> Nivel 3: Aguas Medias (50 - 149 streams)</span>
                    <small class="text-secondary">${layer3.length} artistas</small>
                </div>
                <div class="d-flex flex-wrap gap-1.5">${renderLayerBadges(layer3)}</div>
            </div>

            <!-- Nivel 4: Profundidades -->
            <div class="p-3 rounded-3 border border-secondary border-opacity-25" style="background: linear-gradient(135deg, rgba(30, 27, 75, 0.4), rgba(15, 23, 42, 0.6));">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-secondary text-white-50" style="font-size: 0.78rem;"><i class="fa-solid fa-anchor me-1.5"></i> Nivel 4: Profundidades (15 - 49 streams)</span>
                    <small class="text-secondary">${layer4.length} artistas</small>
                </div>
                <div class="d-flex flex-wrap gap-1.5">${renderLayerBadges(layer4)}</div>
            </div>

            <!-- Nivel 5: Abismo Submarino -->
            <div class="p-3 rounded-3 border border-dark border-opacity-50" style="background: #030408;">
                <div class="d-flex align-items-center justify-content-between mb-2">
                    <span class="fw-bold text-secondary" style="font-size: 0.78rem;"><i class="fa-solid fa-gem text-info me-1.5"></i> Nivel 5: Fosas Abisales / Rarezas (&lt;15 streams)</span>
                    <small class="text-secondary">${layer5.length} artistas</small>
                </div>
                <div class="d-flex flex-wrap gap-1.5">${renderLayerBadges(layer5)}</div>
            </div>
        </div>
    `;
}

// ----------------------------------------------------
// 10. CARRERA DE ERAS (BAR CHART RACE ANIMADO)
// ----------------------------------------------------
let erasRaceTimer = null;
let erasRaceFrames = [];
let erasRaceCurrentFrame = 0;
let erasRaceIsPlaying = false;
let erasRaceSpeed = 1000;

async function openErasModal() {
    const modalEl = document.getElementById('erasModal');
    if (!modalEl) return;

    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const db = await getActiveDatabase();
    if (!db || !db.yearlyTops) return;

    prepareErasRaceFrames(db);
    renderErasRaceUI();
}

function prepareErasRaceFrames(db) {
    erasRaceFrames = [];
    const years = ['2019', '2020', '2021', '2022', '2023', '2024', '2025', '2026'];
    const cumulativeArtistMap = {};

    years.forEach(y => {
        const yData = db.yearlyTops[y];
        if (!yData) return;

        (yData.artists || []).forEach(a => {
            cumulativeArtistMap[a.name] = (cumulativeArtistMap[a.name] || 0) + a.plays;
        });

        const top8 = Object.entries(cumulativeArtistMap)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 8)
            .map(([name, plays], idx) => ({ rank: idx + 1, name, plays }));

        erasRaceFrames.push({
            label: `Año ${y}`,
            year: y,
            top: top8
        });
    });

    erasRaceCurrentFrame = 0;
    erasRaceIsPlaying = false;
    clearInterval(erasRaceTimer);
}

function renderErasRaceUI() {
    const body = document.getElementById('eras-modal-body');
    if (!body || erasRaceFrames.length === 0) return;

    body.innerHTML = `
        <div class="d-flex align-items-center justify-content-between p-2.5 mb-3 rounded-3 border border-secondary border-opacity-15" style="background: rgba(255,255,255,0.02);">
            <div class="d-flex align-items-center gap-2">
                <button type="button" id="btn-eras-play" class="btn btn-sm btn-brand rounded-pill px-3 py-1 fw-semibold" onclick="toggleErasRacePlay()">
                    <i class="fa-solid fa-play me-1"></i> Reproducir
                </button>
                <button type="button" class="btn btn-sm btn-outline-secondary rounded-pill px-2.5 py-1 text-white" onclick="resetErasRace()" title="Reiniciar">
                    <i class="fa-solid fa-rotate-left"></i>
                </button>
            </div>
            <div class="d-flex align-items-center gap-2">
                <span id="eras-frame-label" class="fw-bold text-white fs-6">Año 2019</span>
            </div>
        </div>

        <input type="range" class="form-range mb-3" id="eras-scrubber" min="0" max="${erasRaceFrames.length - 1}" value="0" oninput="scrubErasRace(this.value)">

        <div id="eras-bars-container" class="d-flex flex-column gap-2" style="min-height: 320px;">
        </div>
    `;

    renderErasBars();
}

function renderErasBars() {
    const container = document.getElementById('eras-bars-container');
    const label = document.getElementById('eras-frame-label');
    const scrubber = document.getElementById('eras-scrubber');
    if (!container || erasRaceFrames.length === 0) return;

    const frame = erasRaceFrames[erasRaceCurrentFrame];
    if (!frame) return;

    if (label) label.textContent = frame.label;
    if (scrubber) scrubber.value = erasRaceCurrentFrame;

    const maxPlays = Math.max(1, frame.top[0]?.plays || 1);

    container.innerHTML = frame.top.map(item => {
        const pct = Math.max(8, Math.round((item.plays / maxPlays) * 100));
        return `
            <div class="d-flex align-items-center gap-2" style="font-size: 0.78rem;">
                <span class="text-secondary fw-bold" style="width: 24px;">#${item.rank}</span>
                <span class="text-white text-truncate fw-semibold" style="width: 120px;" title="${item.name}">${item.name}</span>
                <div class="progress flex-grow-1" style="height: 18px; background: rgba(255,255,255,0.04); border-radius: 6px;">
                    <div class="progress-bar d-flex align-items-center justify-content-end pe-2 text-dark fw-bold" style="width: ${pct}%; background: linear-gradient(90deg, #a855f7, #ec4899); border-radius: 6px; font-size: 0.68rem; transition: width 0.4s ease;">
                        ${formatNumber(item.plays)}
                    </div>
                </div>
            </div>
        `;
    }).join('');
}

function toggleErasRacePlay() {
    const playBtn = document.getElementById('btn-eras-play');
    if (erasRaceIsPlaying) {
        clearInterval(erasRaceTimer);
        erasRaceIsPlaying = false;
        if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-play me-1"></i> Reproducir';
    } else {
        erasRaceIsPlaying = true;
        if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-pause me-1"></i> Pausar';
        if (erasRaceCurrentFrame >= erasRaceFrames.length - 1) erasRaceCurrentFrame = 0;
        erasRaceTimer = setInterval(() => {
            if (erasRaceCurrentFrame < erasRaceFrames.length - 1) {
                erasRaceCurrentFrame++;
                renderErasBars();
            } else {
                toggleErasRacePlay();
            }
        }, erasRaceSpeed);
    }
}

function scrubErasRace(val) {
    erasRaceCurrentFrame = parseInt(val, 10);
    renderErasBars();
}

function resetErasRace() {
    clearInterval(erasRaceTimer);
    erasRaceIsPlaying = false;
    erasRaceCurrentFrame = 0;
    const playBtn = document.getElementById('btn-eras-play');
    if (playBtn) playBtn.innerHTML = '<i class="fa-solid fa-play me-1"></i> Reproducir';
    renderErasBars();
}

// ----------------------------------------------------
// 11. ENGAGEMENT: RACHA DIARIA, RETO DEL DÍA, NIVEL Y XP
// ----------------------------------------------------
const PROFILE_KEY = 'spoti_profile_v1';
const PROFILE_CLOUD_URL = `${SUPABASE_PROJECT_URL}/rest/v1/spotitracker_profile`;
const STREAK_MEDALS = [7, 30, 100];
const LEVEL_RANKS = [
    { min: 1, name: 'Novato', icon: '<i class="fa-solid fa-seedling text-success"></i>' },
    { min: 5, name: 'Oyente', icon: '<i class="fa-solid fa-headphones text-info"></i>' },
    { min: 10, name: 'Melómano', icon: '<i class="fa-solid fa-guitar text-primary"></i>' },
    { min: 15, name: 'Experto', icon: '<i class="fa-solid fa-fire text-warning"></i>' },
    { min: 25, name: 'Leyenda', icon: '<i class="fa-solid fa-crown text-warning"></i>' },
    { min: 40, name: 'Inmortal', icon: '<i class="fa-solid fa-star text-light"></i>' }
];

let profileState = null;
let engagementInitialized = false;
let engagementRefreshing = false;
let engagementTimer = null;
let profileSyncTimer = null;
let todayPlaysCache = { day: '', at: 0, plays: [] };
let lastEngagementInfo = null;

function localDateKey(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function getProfileState() {
    if (profileState) return profileState;
    let s = {};
    try {
        s = JSON.parse(localStorage.getItem(PROFILE_KEY) || '{}') || {};
    } catch (e) {
        s = {};
    }
    let migratedDrafts = (s.curatorDrafts && typeof s.curatorDrafts === 'object') ? s.curatorDrafts : {};
    if (s.curatorDraft && s.curatorDraft.cycleKey) {
        migratedDrafts = mergeCuratorDraftMaps(migratedDrafts, { [s.curatorDraft.cycleKey]: s.curatorDraft });
    }
    migratedDrafts = mergeCuratorDraftMaps(migratedDrafts, readLocalCuratorDrafts());

    profileState = {
        visitDays: Array.isArray(s.visitDays) ? s.visitDays : [],
        completed: s.completed || {},
        rerolls: s.rerolls || {},
        lastLevel: s.lastLevel || 0,
        bestStreak: s.bestStreak || 0,
        streamOverrides: s.streamOverrides || getCustomStreamOverrides(),
        curatorDrafts: migratedDrafts
    };
    return profileState;
}

function saveProfileState() {
    try {
        const st = getProfileState();
        st.streamOverrides = getCustomStreamOverrides();
        localStorage.setItem(PROFILE_KEY, JSON.stringify(st));
    } catch (e) {}
    clearTimeout(profileSyncTimer);
    profileSyncTimer = setTimeout(pushProfileToCloud, 1800);
}

function mergeStreamOverridesObjects(localOvr, remoteOvr) {
    const merged = { tracks: { ...(localOvr?.tracks || {}) }, artists: { ...(localOvr?.artists || {}) } };
    if (remoteOvr?.tracks) {
        Object.entries(remoteOvr.tracks).forEach(([k, rVal]) => {
            const lVal = merged.tracks[k];
            if (!lVal || (rVal.updatedAt && (!lVal.updatedAt || rVal.updatedAt > lVal.updatedAt))) {
                merged.tracks[k] = rVal;
            }
        });
    }
    if (remoteOvr?.artists) {
        Object.entries(remoteOvr.artists).forEach(([k, rVal]) => {
            const lVal = merged.artists[k];
            if (!lVal || (rVal.updatedAt && (!lVal.updatedAt || rVal.updatedAt > lVal.updatedAt))) {
                merged.artists[k] = rVal;
            }
        });
    }
    return merged;
}

async function pushProfileToCloud() {
    if (isDemoMode()) return false;
    const st = getProfileState();
    st.streamOverrides = getCustomStreamOverrides();
    const payload = {
        id: 'default',
        user_id: 'Vrak_23',
        state: st,
        updated_at: new Date().toISOString()
    };

    // 1. Push to Supabase
    let supabaseOk = false;
    try {
        const res = await fetch(PROFILE_CLOUD_URL, {
            method: 'POST',
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
                'Content-Type': 'application/json',
                'Prefer': 'resolution=merge-duplicates'
            },
            body: JSON.stringify(payload)
        });
        supabaseOk = Boolean(res && res.ok);
    } catch (e) {
        console.warn('No se pudo respaldar el perfil en Supabase:', e);
    }

    // 2. Push to Firebase Firestore (spotitracker-87628) if initialized
    try {
        if (firestoreDb && !isFirestoreBlocked) {
            await firestoreDb.collection('spotitracker_profile').doc('default').set(payload, { merge: true });
        }
    } catch (e) {
        isFirestoreBlocked = true;
        console.warn('Firebase Firestore push warning:', e);
    }
    return supabaseOk;
}

async function pullProfileFromCloud() {
    let remote = null;

    // 1. Try pulling from Supabase
    try {
        const res = await fetch(`${PROFILE_CLOUD_URL}?id=eq.default&select=state`, {
            headers: {
                'apikey': SUPABASE_ANON_KEY,
                'Authorization': `Bearer ${SUPABASE_ANON_KEY}`
            }
        });
        if (res.ok) {
            const rows = await res.json();
            if (rows?.[0]?.state) remote = rows[0].state;
        }
    } catch (e) {
        console.warn('No se pudo leer el perfil desde Supabase:', e);
    }

    // 2. Also check Firebase Firestore
    try {
        if (firestoreDb && !isFirestoreBlocked) {
            const docSnap = await firestoreDb.collection('spotitracker_profile').doc('default').get();
            if (docSnap.exists) {
                const fbState = docSnap.data()?.state;
                if (fbState && typeof fbState === 'object') {
                    if (!remote) {
                        remote = fbState;
                    } else if (fbState.streamOverrides) {
                        remote.streamOverrides = mergeStreamOverridesObjects(remote.streamOverrides, fbState.streamOverrides);
                    }
                }
            }
        }
    } catch (e) {
        isFirestoreBlocked = true;
    }

    if (!remote || typeof remote !== 'object') return;

    const local = getProfileState();
    const days = new Set([...(local.visitDays || []), ...(remote.visitDays || [])]);
    local.visitDays = Array.from(days).sort();
    local.completed = { ...(remote.completed || {}), ...local.completed };
    local.rerolls = { ...(remote.rerolls || {}), ...local.rerolls };
    local.lastLevel = Math.max(local.lastLevel || 0, remote.lastLevel || 0);
    local.bestStreak = Math.max(local.bestStreak || 0, remote.bestStreak || 0);

    if (remote.streamOverrides && (remote.streamOverrides.tracks || remote.streamOverrides.artists)) {
        const localOvr = getCustomStreamOverrides();
        const mergedOvr = mergeStreamOverridesObjects(localOvr, remote.streamOverrides);
        local.streamOverrides = mergedOvr;
        saveCustomStreamOverridesToStorage(mergedOvr, true);
        applyCustomOverridesToTidal();
        if (typeof updateStatStrip === 'function') updateStatStrip();
        if (typeof renderCatalogActivityChart === 'function') renderCatalogActivityChart(currentRange, unifiedDb || spotifyDb);
    }

    let remoteDrafts = (remote.curatorDrafts && typeof remote.curatorDrafts === 'object') ? remote.curatorDrafts : {};
    if (remote.curatorDraft && typeof remote.curatorDraft === 'object' && remote.curatorDraft.cycleKey) {
        remoteDrafts = mergeCuratorDraftMaps(remoteDrafts, { [remote.curatorDraft.cycleKey]: remote.curatorDraft });
    }
    if (Object.keys(remoteDrafts).length > 0) {
        const localDrafts = getAllSavedCuratorDrafts();
        const mergedDrafts = mergeCuratorDraftMaps(localDrafts, remoteDrafts);
        local.curatorDrafts = mergedDrafts;
        delete local.curatorDraft;
        writeLocalCuratorDrafts(mergedDrafts);

        if (!curatorDraftDirty && window._curatorInitialized) {
            const sel = getSelectedCuratorCycleParts();
            const curY = curatorCurrentCycleInfo.year || sel.year || '';
            const curH = curatorCurrentCycleInfo.half || sel.half || '';
            const curKey = curY && curH ? `${curY}-${curH}` : '';
            if (curKey && remoteDrafts[curKey]) {
                const hadDraft = applySavedDraftForCycle(curY, curH);
                loadCuratorCandidates(false, hadDraft);
            }
        }
    }

    saveProfileState();
}

function registerVisitToday() {
    const st = getProfileState();
    const today = localDateKey();
    if (!st.visitDays.includes(today)) {
        st.visitDays.push(today);
        st.visitDays.sort();
        saveProfileState();
    }
}

function lastFmArtistName(t) {
    return t?.artist?.['#text'] || t?.artist?.name || '';
}

function getActivityDaySet() {
    const set = new Set(getProfileState().visitDays);
    (lastFmRecentDelta || []).forEach(t => {
        if (t?.date?.uts) set.add(localDateKey(new Date(parseInt(t.date.uts, 10) * 1000)));
    });
    const db = unifiedDb || spotifyDb;
    (db?.recent || []).forEach(r => {
        if (r?.ts) set.add(localDateKey(new Date(r.ts)));
    });
    (todayPlaysCache.plays || []).forEach(p => set.add(localDateKey(p.date)));
    return set;
}

function getStreakInfo() {
    const days = getActivityDaySet();
    const cursor = new Date();
    cursor.setHours(12, 0, 0, 0);
    if (!days.has(localDateKey(cursor))) cursor.setDate(cursor.getDate() - 1);

    let current = 0;
    while (days.has(localDateKey(cursor))) {
        current++;
        cursor.setDate(cursor.getDate() - 1);
    }

    // Mejor racha histórica entre los días registrados
    const sorted = Array.from(days).sort();
    let best = 0;
    let run = 0;
    let prev = null;
    sorted.forEach(k => {
        const d = new Date(`${k}T12:00:00`);
        if (prev && Math.round((d - prev) / 86400000) === 1) run++;
        else run = 1;
        if (run > best) best = run;
        prev = d;
    });

    const st = getProfileState();
    best = Math.max(best, current, st.bestStreak || 0);
    if (best > (st.bestStreak || 0)) {
        st.bestStreak = best;
        saveProfileState();
    }
    return { current, best, days };
}

// ---------- Retos del día ----------
function dbArtistLookup(db, name) {
    const l = db?.artistsLookup;
    if (!l) return null;
    return l[(name || '').trim().toLowerCase()] || l[normalizeKey(name)] || null;
}

function dbTrackLookup(db, name, artist) {
    const l = db?.tracksLookup;
    if (!l) return null;
    return l[`${(name || '').trim().toLowerCase()}:::${(artist || '').trim().toLowerCase()}`] || null;
}

const DAILY_CHALLENGES = [
    {
        id: 'count', icon: 'fa-headphones', title: 'Maratón ligero',
        desc: 'Escucha 15 canciones hoy', target: 15,
        evaluate: (plays) => plays.length
    },
    {
        id: 'variety', icon: 'fa-users', title: 'Variedad total',
        desc: 'Escucha 4 artistas distintos hoy', target: 4,
        evaluate: (plays) => new Set(plays.map(p => normalizeKey(p.artist))).size
    },
    {
        id: 'morning', icon: 'fa-sun', title: 'Arranque sonoro',
        desc: 'Escucha 5 canciones antes del mediodía', target: 5,
        evaluate: (plays) => plays.filter(p => p.date.getHours() < 12).length
    },
    {
        id: 'comeback', icon: 'fa-rotate-left', title: 'Reencuentro',
        desc: 'Escucha un artista que no oías hace más de 1 año', target: 1,
        evaluate: (plays, db, known) => {
            const found = new Set();
            plays.forEach(p => {
                const k = normalizeKey(p.artist);
                if (known.has(k)) return;
                const a = dbArtistLookup(db, p.artist);
                if (a?.last && (Date.now() - new Date(a.last).getTime()) > 365 * 86400000) found.add(k);
            });
            return found.size;
        }
    },
    {
        id: 'throwback', icon: 'fa-clock-rotate-left', title: 'Máquina del tiempo',
        desc: 'Escucha 3 canciones que descubriste entre 2019 y 2021', target: 3,
        evaluate: (plays, db) => plays.filter(p => {
            const t = dbTrackLookup(db, p.name, p.artist);
            return t?.first && new Date(t.first).getFullYear() <= 2021;
        }).length
    },
    {
        id: 'discover', icon: 'fa-compass', title: 'Explorador',
        desc: 'Escucha un artista que nunca habías escuchado', target: 1,
        evaluate: (plays, db, known) => {
            const found = new Set();
            plays.forEach(p => {
                const k = normalizeKey(p.artist);
                if (!k || known.has(k)) return;
                if (!dbArtistLookup(db, p.artist)) found.add(k);
            });
            return found.size;
        }
    }
];

function getTodayChallenge() {
    const today = localDateKey();
    const seed = today.split('-').reduce((acc, n) => acc * 31 + parseInt(n, 10), 7);
    const offset = getProfileState().rerolls[today] || 0;
    return DAILY_CHALLENGES[(seed + offset) % DAILY_CHALLENGES.length];
}

async function getTodayPlays(db) {
    const todayKey = localDateKey();
    const startToday = new Date();
    startToday.setHours(0, 0, 0, 0);
    const hasSource = !isDemoMode() && !!getCurrentAuthUser();

    if (todayPlaysCache.day !== todayKey) todayPlaysCache = { day: todayKey, at: 0, plays: [] };

    if (hasSource) {
        await fetchLastFmDelta();
        if (Date.now() - todayPlaysCache.at > 90000) {
            try {
                const listens = await fetchSupabaseListens({ fromIso: startToday.toISOString(), limit: 500 });
                const dedupedList = dedupeScrobbleList(listensToLastFmTracks(listens), 60);
                todayPlaysCache = {
                    day: todayKey,
                    at: Date.now(),
                    plays: dedupedList.map(t => ({
                        name: t.name,
                        artist: lastFmArtistName(t),
                        album: t.album?.['#text'] || '',
                        date: new Date(parseInt(t.date.uts, 10) * 1000)
                    }))
                };
            } catch (e) {
                console.warn('No se pudieron leer las escuchas de hoy:', e);
            }
        }
    }

    const knownBefore = new Set();
    (lastFmRecentDelta || []).forEach(t => {
        if (t?.date?.uts && parseInt(t.date.uts, 10) * 1000 < startToday.getTime()) {
            knownBefore.add(normalizeKey(lastFmArtistName(t)));
        }
    });
    (db?.recent || []).forEach(r => {
        if (r?.ts && new Date(r.ts).getTime() < startToday.getTime()) knownBefore.add(normalizeKey(r.artist));
    });

    return { plays: todayPlaysCache.plays, knownBefore, hasSource };
}

async function evaluateDailyChallenge(db) {
    const ch = getTodayChallenge();
    const { plays, knownBefore, hasSource } = await getTodayPlays(db);
    const raw = ch.evaluate(plays, db, knownBefore);
    const progress = Math.min(ch.target, raw);
    return { ch, progress, done: progress >= ch.target, hasSource, playsToday: plays.length };
}

function rerollDailyChallenge() {
    const st = getProfileState();
    const today = localDateKey();
    if (st.rerolls[today] || st.completed[today]) return;
    st.rerolls[today] = 1;
    saveProfileState();
    refreshEngagement();
}

// ---------- Nivel y XP ----------
function computeLevelInfo(db) {
    const st = getProfileState();
    const artists = Object.values(db?.artistsLookup || {});
    const streams = db?.summary?.validStreams || artists.reduce((a, x) => a + (x.plays || 0), 0);

    const xpPlays = Math.floor(streams / 20);
    const xpMilestones = artists.reduce((a, x) => a + Math.floor((x.plays || 0) / 100), 0) * 10;
    const xpChallenges = Object.keys(st.completed).length * 40;
    const xpDays = st.visitDays.length * 5;
    const xp = xpPlays + xpMilestones + xpChallenges + xpDays;

    const level = Math.max(1, Math.floor((1 + Math.sqrt(1 + 4 * xp / 75)) / 2));
    const floorXp = 75 * level * (level - 1);
    const nextXp = 75 * (level + 1) * level;
    const pct = Math.min(100, Math.round(((xp - floorXp) / (nextXp - floorXp)) * 100));
    const rank = [...LEVEL_RANKS].reverse().find(r => level >= r.min) || LEVEL_RANKS[0];

    return {
        xp, level, rank, floorXp, nextXp, pct,
        breakdown: { xpPlays, xpMilestones, xpChallenges, xpDays }
    };
}

function showEngagementToast(icon, title, text) {
    const el = document.createElement('div');
    el.className = 'engagement-toast';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:2100;max-width:92vw;min-width:260px;padding:12px 16px;border-radius:14px;background:rgba(20,20,28,0.96);border:1px solid rgba(168,85,247,0.45);box-shadow:0 10px 30px rgba(0,0,0,0.5);color:#fff;display:flex;align-items:center;gap:12px;';
    el.innerHTML = `
        <span style="font-size:1.6rem;">${icon}</span>
        <div><div class="fw-bold" style="font-size:0.88rem;">${title}</div><div class="text-secondary" style="font-size:0.76rem;">${text}</div></div>
    `;
    document.body.appendChild(el);
    setTimeout(() => {
        el.style.transition = 'opacity 0.4s ease';
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 450);
    }, 4600);
}

function engagementConfetti() {
    if (typeof confetti === 'function') {
        confetti({ particleCount: 80, spread: 75, origin: { y: 0.7 } });
    }
}

async function initEngagement(db) {
    if (!db || engagementInitialized) return;
    engagementInitialized = true;
    getProfileState();
    registerVisitToday();
    await pullProfileFromCloud();
    engagementTimer = setInterval(refreshEngagement, 120000);
    await refreshEngagement();
}

async function refreshEngagement() {
    if (engagementRefreshing) return;
    engagementRefreshing = true;
    try {
        const db = await getActiveDatabase();
        if (!db) return;

        const st = getProfileState();
        const today = localDateKey();
        const challenge = await evaluateDailyChallenge(db);
        const alreadyDone = !!st.completed[today];

        if (challenge.done && !alreadyDone) {
            st.completed[today] = challenge.ch.id;
            saveProfileState();
            showEngagementToast('<i class="fa-solid fa-award text-warning"></i>', '¡Reto del día completado!', `${challenge.ch.title}: +40 XP`);
            engagementConfetti();
        }
        challenge.done = challenge.done || !!st.completed[today];

        const streak = getStreakInfo();
        const level = computeLevelInfo(db);

        if (st.lastLevel && level.level > st.lastLevel) {
            setTimeout(() => {
                showEngagementToast(level.rank.icon, `¡Subiste al nivel ${level.level}!`, `Ahora eres ${level.rank.name}`);
                engagementConfetti();
            }, challenge.done && !alreadyDone ? 1800 : 0);
        }
        if (level.level !== st.lastLevel) {
            st.lastLevel = level.level;
            saveProfileState();
        }

        lastEngagementInfo = { challenge, streak, level };
        // renderEngagementStrip(lastEngagementInfo);
        renderEngagementPill(lastEngagementInfo);
        updateProfileHeroStats(lastEngagementInfo);
        renderProfileHeroBadges(getEffectiveUserIdentity(), lastEngagementInfo);

        if (currentActiveView === 'profile') {
            renderProgressModal(lastEngagementInfo);
        }
    } catch (e) {
        console.warn('Error actualizando engagement:', e);
    } finally {
        engagementRefreshing = false;
    }
}

function renderEngagementPill({ streak, level }) {
    const pill = document.getElementById('btn-open-progress-nav');
    if (pill) {
        pill.classList.remove('d-none');
        pill.innerHTML = `<span><i class="fa-solid fa-fire me-1 text-warning"></i>${streak.current}</span><span class="text-secondary">·</span><span>Nv ${level.level}</span>`;
        pill.title = `Racha de ${streak.current} día(s) · Nivel ${level.level} ${level.rank.name}`;
    }

    // Actualizar también la tarjeta de usuario en el menú drawer si existe
    const drawerStreak = document.getElementById('drawer-streak-num');
    if (drawerStreak) drawerStreak.textContent = streak.current;
    const drawerLevelTitle = document.getElementById('drawer-level-title');
    if (drawerLevelTitle) drawerLevelTitle.textContent = `Nivel ${level.level} · ${level.rank.name}`;
    const drawerLevelBar = document.getElementById('drawer-level-progress-bar');
    if (drawerLevelBar) drawerLevelBar.style.width = `${level.pct}%`;
}

function renderEngagementStrip({ challenge, streak, level }) {
    const strip = document.getElementById('engagement-strip');
    if (!strip) return;
    strip.classList.remove('d-none');

    const { ch, progress, done, hasSource } = challenge;
    const pct = Math.min(100, Math.round((progress / ch.target) * 100));
    const status = done
        ? '<span class="text-success fw-semibold"><i class="fa-solid fa-circle-check me-1"></i>¡Completado!</span>'
        : (hasSource ? `${progress} / ${ch.target}` : 'Conecta Last.fm');

    strip.innerHTML = `
        <div onclick="openProfileSection()" class="d-flex align-items-center justify-content-between gap-3 px-3 py-2 rounded-3 border" style="cursor:pointer;background:linear-gradient(90deg, rgba(168,85,247,0.06), rgba(255,255,255,0.02));border-color:rgba(255,255,255,0.08) !important;transition:border-color 0.2s;" onmouseenter="this.style.borderColor='rgba(168,85,247,0.3)'" onmouseleave="this.style.borderColor='rgba(255,255,255,0.08)'">
            <!-- Nivel e Icono -->
            <div class="d-flex align-items-center gap-2 flex-shrink-0">
                <span style="font-size:1.35rem;line-height:1;">${level.rank.icon}</span>
                <div style="min-width:85px;">
                    <div class="fw-bold text-white text-truncate" style="font-size:0.75rem;">Nv ${level.level} · ${level.rank.name}</div>
                    <div class="progress" style="height:4px;background:rgba(255,255,255,0.08);border-radius:2px;margin-top:2px;">
                        <div class="progress-bar" style="width:${level.pct}%;background:linear-gradient(90deg,#a855f7,#ec4899);"></div>
                    </div>
                </div>
            </div>

            <!-- Reto del día compacto -->
            <div class="flex-grow-1 overflow-hidden px-1" style="min-width:140px;">
                <div class="d-flex align-items-center justify-content-between gap-2" style="font-size:0.72rem;">
                    <span class="text-white text-truncate">
                        <i class="fa-solid ${ch.icon} text-warning me-1"></i>
                        <strong>${ch.title}:</strong>
                        <span class="text-secondary d-none d-sm-inline ms-1">${ch.desc}</span>
                    </span>
                    <span class="text-secondary flex-shrink-0" style="font-size:0.68rem;">${status}</span>
                </div>
                <div class="progress mt-1" style="height:4px;background:rgba(255,255,255,0.08);border-radius:2px;">
                    <div class="progress-bar ${done ? 'bg-success' : ''}" style="width:${pct}%;${done ? '' : 'background:linear-gradient(90deg,#f59e0b,#eab308);'}"></div>
                </div>
            </div>

            <!-- Racha y link -->
            <div class="d-flex align-items-center gap-2 flex-shrink-0">
                <div class="text-center" style="line-height:1.1;">
                    <div class="fw-bold text-white" style="font-size:0.85rem;"><i class="fa-solid fa-fire me-1 text-warning"></i>${streak.current}</div>
                    <div class="text-secondary" style="font-size:0.60rem;">días</div>
                </div>
            </div>
        </div>
    `;
}

function renderStreakCalendar(daySet) {
    // Registro Semanal de Actividad (Lunes a Domingo con días claros y estadísticas comprensibles)
    const today = new Date();
    const dayOfWeek = (today.getDay() + 6) % 7; // 0=Lun, 1=Mar, ..., 6=Dom
    const monday = new Date(today);
    monday.setDate(today.getDate() - dayOfWeek);
    monday.setHours(12, 0, 0, 0);

    const dayLabels = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    let completedThisWeek = 0;

    let weekChips = '';
    for (let i = 0; i < 7; i++) {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        const key = localDateKey(d);
        const isToday = i === dayOfWeek;
        const isFuture = i > dayOfWeek;
        const active = daySet && daySet.has(key);
        if (active) completedThisWeek++;

        const bg = active 
            ? 'background: linear-gradient(135deg, rgba(168, 85, 247, 0.35), rgba(236, 72, 153, 0.25)); border: 1.5px solid #a855f7;' 
            : (isFuture ? 'background: rgba(255, 255, 255, 0.02); border: 1px dashed rgba(255, 255, 255, 0.1); opacity: 0.45;' : 'background: rgba(255, 255, 255, 0.04); border: 1px solid rgba(255, 255, 255, 0.1);');
        
        const badgeIcon = active 
            ? '<i class="fa-solid fa-check text-success fs-6"></i>' 
            : (isToday ? '<i class="fa-solid fa-fire text-warning animate-pulse"></i>' : '<i class="fa-regular fa-circle text-secondary opacity-50"></i>');

        weekChips += `
            <div class="flex-grow-1 p-2 rounded-3 text-center" style="${bg} min-width: 44px; ${isToday ? 'box-shadow: 0 0 12px rgba(251, 191, 36, 0.25); border-color: #fbbf24 !important;' : ''}">
                <div class="fw-bold mb-1 ${isToday ? 'text-warning' : 'text-secondary'}" style="font-size: 0.72rem;">${dayLabels[i]}</div>
                <div class="d-flex align-items-center justify-content-center" style="height: 26px;">${badgeIcon}</div>
                <small class="text-secondary d-block mt-0.5" style="font-size: 0.65rem;">${d.getDate()}</small>
            </div>
        `;
    }

    return `
        <div class="mt-2 mb-2 p-2.5 rounded-3" style="background: rgba(0, 0, 0, 0.25); border: 1px solid rgba(255, 255, 255, 0.06);">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <span class="text-secondary small fw-semibold" style="font-size: 0.74rem;">
                    <i class="fa-regular fa-calendar-check text-info me-1.5"></i>Actividad de esta semana
                </span>
                <span class="badge" style="background: rgba(168, 85, 247, 0.15); color: #c084fc; border: 1px solid rgba(168, 85, 247, 0.3); font-size: 0.70rem;">
                    ${completedThisWeek} de 7 días completados
                </span>
            </div>
            <div class="d-flex gap-1.5 justify-content-between overflow-x-auto pb-1" style="scrollbar-width: none;">
                ${weekChips}
            </div>
            <div class="d-flex align-items-center justify-content-between mt-2 pt-1 border-top border-secondary border-opacity-10 text-secondary" style="font-size: 0.70rem;">
                <span><i class="fa-solid fa-circle-info me-1 text-primary"></i>Ingresa cada día y escucha música para mantener tu racha viva.</span>
                <strong class="text-white">${daySet ? daySet.size : 0} días activos en total</strong>
            </div>
        </div>
    `;
}

function renderProgressModal({ challenge, streak, level }) {
    const body = document.getElementById('profile-section-content') || document.getElementById('progress-modal-body');
    const challengeSlot = document.getElementById('profile-challenge-slot');
    if (!body) return;

    const st = getProfileState();
    const today = localDateKey();
    const { ch, progress, done, hasSource } = challenge;
    const pct = Math.round((progress / ch.target) * 100);
    const completedCount = Object.keys(st.completed).length;
    const canReroll = !done && !st.rerolls[today];
    const b = level.breakdown;

    const medals = STREAK_MEDALS.map(n => {
        const got = streak.best >= n;
        return `<span class="badge rounded-pill px-2.5 py-1" style="background:${got ? 'rgba(234,179,8,0.15)' : 'rgba(255,255,255,0.04)'};border:1px solid ${got ? 'rgba(234,179,8,0.45)' : 'rgba(255,255,255,0.1)'};color:${got ? '#fbbf24' : '#8b8b99'};font-size:0.72rem;"><i class="fa-solid ${got ? 'fa-award text-warning' : 'fa-lock opacity-50'} me-1"></i>${n} días</span>`;
    }).join(' ');

    const challengeHtml = `
        <div class="profile-progress-card h-100 d-flex flex-column justify-content-between" style="background:radial-gradient(circle at 90% 0%, rgba(234,179,8,0.12), transparent 42%), linear-gradient(145deg, rgba(33,36,44,0.72), rgba(11,13,18,0.84)); border-color:rgba(234,179,8,0.28);">
            <div>
                <div class="d-flex align-items-center justify-content-between mb-2 gap-2">
                    <span class="fw-bold text-white" style="font-size:0.88rem;"><i class="fa-solid ${ch.icon} text-warning me-1.5"></i>Reto del día: ${ch.title}</span>
                    <span class="badge flex-shrink-0" style="background:rgba(234,179,8,0.15);color:#fbbf24;border:1px solid rgba(234,179,8,0.35);">+40 XP</span>
                </div>
                <p class="text-secondary mb-3" style="font-size:0.80rem;">${ch.desc}</p>
                <div class="progress" style="height:8px;background:rgba(255,255,255,0.08);border-radius:4px;">
                    <div class="progress-bar ${done ? 'bg-success' : ''}" style="width:${pct}%;${done ? '' : 'background:linear-gradient(90deg,#f59e0b,#eab308);'}"></div>
                </div>
            </div>
            <div class="d-flex align-items-center justify-content-between flex-wrap gap-2 mt-3 pt-2 border-top border-secondary border-opacity-10" style="font-size:0.74rem;">
                <span class="${done ? 'text-success fw-semibold' : 'text-secondary'}">${done ? '✓ ¡Completado hoy!' : (hasSource ? `Progreso: ${progress} / ${ch.target}` : 'Conecta Last.fm para registrar tus escuchas del día')}</span>
                ${canReroll ? '<button type="button" class="btn btn-sm btn-outline-secondary text-white rounded-pill py-1 px-2.5" style="font-size:0.72rem;" onclick="rerollDailyChallenge()"><i class="fa-solid fa-shuffle me-1"></i>Cambiar reto</button>' : ''}
            </div>
        </div>
    `;

    body.innerHTML = `
        <div class="profile-progress-card" style="background:radial-gradient(circle at 90% 0%, rgba(168,85,247,0.16), transparent 42%), linear-gradient(145deg, rgba(33,36,44,0.72), rgba(11,13,18,0.84)); border-color:rgba(168,85,247,0.32);">
            <div class="d-flex align-items-center gap-3 mb-2">
                <span style="font-size:2.1rem;line-height:1;">${level.rank.icon}</span>
                <div class="flex-grow-1 min-w-0">
                    <div class="fw-bold text-white" style="font-size:1.05rem;">Nivel ${level.level} · ${level.rank.name}</div>
                    <div class="text-secondary" style="font-size:0.74rem; font-variant-numeric: tabular-nums;">${formatNumber(level.xp)} XP en total</div>
                </div>
            </div>
            <div class="progress" style="height:8px;background:rgba(255,255,255,0.08);border-radius:4px;">
                <div class="progress-bar" style="width:${level.pct}%;background:linear-gradient(90deg,#a855f7,#ec4899);"></div>
            </div>
            <div class="d-flex justify-content-between text-secondary mt-1" style="font-size:0.68rem; font-variant-numeric: tabular-nums;">
                <span>Nv ${level.level}</span>
                <span>Faltan ${formatNumber(level.nextXp - level.xp)} XP para Nv ${level.level + 1}</span>
            </div>
            <div class="row g-1 mt-2 pt-2 border-top border-secondary border-opacity-10" style="font-size:0.70rem; font-variant-numeric: tabular-nums;">
                <div class="col-6"><span class="text-secondary">Reproducciones</span> <strong class="text-white float-end">+${formatNumber(b.xpPlays)}</strong></div>
                <div class="col-6"><span class="text-secondary">Hitos +100</span> <strong class="text-white float-end">+${formatNumber(b.xpMilestones)}</strong></div>
                <div class="col-6"><span class="text-secondary">Retos (${completedCount})</span> <strong class="text-white float-end">+${formatNumber(b.xpChallenges)}</strong></div>
                <div class="col-6"><span class="text-secondary">Días activos</span> <strong class="text-white float-end">+${formatNumber(b.xpDays)}</strong></div>
            </div>
        </div>

        <div class="profile-progress-card">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <span class="fw-bold text-white" style="font-size:0.86rem;"><i class="fa-solid fa-fire text-warning me-1.5"></i>Racha: ${streak.current} día${streak.current === 1 ? '' : 's'}</span>
                <span class="text-secondary" style="font-size:0.72rem; font-variant-numeric: tabular-nums;">Mejor racha: <strong class="text-white">${streak.best}</strong></span>
            </div>
            ${renderStreakCalendar(streak.days)}
            <div class="d-flex flex-wrap gap-1.5 mt-2">${medals}</div>
        </div>

        ${challengeSlot ? '' : challengeHtml}
    `;

    if (challengeSlot) {
        challengeSlot.innerHTML = challengeHtml;
    }
}

async function openProfileSection() {
    switchAppView('profile');
}
window.openProgressModal = openProfileSection;
window.openProfileSection = openProfileSection;


// ----------------------------------------------------
// SISTEMA DE NAVEGACIÓN POR VISTAS (HOME / TOPS / HUB / PERFIL)
// ----------------------------------------------------
let currentActiveView = 'home';

const VIEW_ROUTES = {
    home: '/',
    catalog: '/tops',
    hub: '/analisis',
    curator: '/curador',
    profile: '/perfil'
};

const VIEW_TITLES = {
    home: '',
    catalog: 'Tops & Catalogo',
    hub: 'Analisis & Historial',
    curator: 'Curador Semestral',
    profile: 'Mi Perfil'
};

function getViewFromPath(pathname) {
    const normalizedPath = (pathname || '/').replace(/\/+$/, '') || '/';
    if (normalizedPath === '/progreso') return 'profile';
    const entry = Object.entries(VIEW_ROUTES).find(([, route]) =>
        route === normalizedPath
    );
    return entry ? entry[0] : 'home';
}

function updateViewUrl(viewName, replace = false) {
    const route = VIEW_ROUTES[viewName] || VIEW_ROUTES.home;
    const currentUrl = window.location.pathname + window.location.search;
    if (currentUrl === route) return;

    const state = { tuneTrackerView: viewName };
    if (replace) {
        window.history.replaceState(state, document.title, route);
    } else {
        window.history.pushState(state, document.title, route);
    }
}

function switchAppView(viewName, options = {}) {
    if (!viewName) viewName = 'home';
    closeLastFmDateMenu();

    // Control de acceso para Playlists Semestrales (Curador) - Exclusivo Admin
    if (viewName === 'curator') {
        if (!isAppOwner()) {
            switchAppView('home', { replace: true });
            return;
        }
    }

    updateViewUrl(viewName, options.replace === true);
    const viewTitle = VIEW_TITLES[viewName];
    document.title = viewTitle ? `${viewTitle} | Tune Tracker` : 'Tune Tracker';

    currentActiveView = viewName;

    // 1. Alternar secciones visibles
    const sections = {
        home: document.getElementById('section-home'),
        catalog: document.getElementById('section-catalog'),
        hub: document.getElementById('section-hub'),
        curator: document.getElementById('section-curator'),
        profile: document.getElementById('section-profile')
    };

    Object.keys(sections).forEach(key => {
        const el = sections[key];
        if (!el) return;
        if (key === viewName) {
            el.classList.remove('d-none');
        } else {
            el.classList.add('d-none');
        }
    });

    // 2. Sincronizar estilos activos en Bottom Navigation Bar
    document.querySelectorAll('.bottom-nav-item').forEach(btn => {
        const tab = btn.getAttribute('data-tab');
        if (tab === viewName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // 3. Sincronizar estilos activos en Desktop Top Tabs
    document.querySelectorAll('.desktop-nav-btn').forEach(btn => {
        const tab = btn.getAttribute('data-tab');
        if (tab === viewName) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    });

    // 4. Acciones diferidas para que el navegador pinte el cambio de vista al instante (0ms lag)
    setTimeout(() => {
        if (viewName === 'home') {
            refreshHomeView();
        } else if (viewName === 'catalog') {
            if (!currentLoadedItems || currentLoadedItems.length === 0) {
                catalogNeedsRefresh = false;
                loadStats();
            } else if (catalogNeedsRefresh || currentType === 'recent') {
                catalogNeedsRefresh = false;
                loadStats(true);
            }
        } else if (viewName === 'hub') {
            renderAnalysisOverview();
        } else if (viewName === 'curator') {
            initCuratorSectionIfNeeded();
        } else if (viewName === 'profile') {
            renderProfileSection();
            renderWrappedTeaser();
        }
    }, 15);

    // Scroll suave hacia el inicio
    window.scrollTo({ top: 0, behavior: 'instant' });
}
window.switchAppView = switchAppView;

window.addEventListener('popstate', () => {
    const viewName = getViewFromPath(window.location.pathname);
    if (viewName === 'curator' && !isAppOwner()) {
        switchAppView('home', { replace: true });
        return;
    }
    switchAppView(viewName, { replace: true });
});

async function renderAnalysisOverview() {
    const container = document.getElementById('analysis-overview');
    if (!container) return;
    container.innerHTML = '<div class="text-center py-4 text-secondary"><span class="spinner-border spinner-border-sm me-2 text-info"></span>Construyendo tu evolución musical...</div>';

    const [db, insights, recent] = await Promise.all([
        getActiveDatabase(true),
        loadInsightsData(),
        fetchLastFmDelta(),
        isAppOwner() ? loadTidalEstimates().catch(() => null) : Promise.resolve(null)
    ]);
    if (!db) {
        container.innerHTML = '<div class="text-center py-4 text-secondary">No hay suficientes datos para mostrar el análisis.</div>';
        return;
    }

    window.__analysisTimeline = Array.isArray(recent) ? recent : [];
    window.__analysisDb = db;
    window.__analysisInsights = insights;
    switchAnalysisTab(window.__analysisActiveTab || 'timeline');
}
window.renderAnalysisOverview = renderAnalysisOverview;

function getMondayStart(date = new Date()) {
    const result = new Date(date);
    const day = result.getDay();
    const diff = day === 0 ? -6 : 1 - day;
    result.setHours(0, 0, 0, 0);
    result.setDate(result.getDate() + diff);
    return result;
}

function getAnalysisTrackArtist(track) {
    if (!track) return '';
    if (track.artist?.['#text']) return track.artist['#text'];
    if (track.artist?.name) return track.artist.name;
    return typeof track.artist === 'string' ? track.artist : '';
}

function switchAnalysisTab(tabName) {
    window.__analysisActiveTab = tabName;
    document.querySelectorAll('.analysis-secondary-tab').forEach(tab => {
        tab.classList.toggle('active', tab.dataset.analysisTab === tabName);
    });

    const container = document.getElementById('analysis-overview');
    if (!container) return;
    if (tabName === 'timeline') renderAnalysisTimeline(container);
    else if (tabName === 'weekly') renderAnalysisWeekly(container);
    else if (tabName === 'patterns') renderAnalysisPatterns(container);
    else renderAnalysisSummary(container);
}
window.switchAnalysisTab = switchAnalysisTab;

function renderAnalysisTimeline(container) {
    const tracks = window.__analysisTimeline || [];
    const db = window.__analysisDb;
    const nowPlaying = tracks.find(track => track['@attr']?.nowplaying === 'true');
    const recent = tracks.filter(track => track['@attr']?.nowplaying !== 'true').slice(0, 12);

    const dailyCounts = {};
    tracks.forEach(track => {
        const uts = parseInt(track.date?.uts || track.uts, 10);
        if (!uts) return;
        const date = new Date(uts * 1000);
        const key = date.toISOString().slice(0, 10);
        dailyCounts[key] = (dailyCounts[key] || 0) + 1;
    });
    const activeDays = Object.entries(dailyCounts)
        .sort((a, b) => b[0].localeCompare(a[0]))
        .slice(0, 7);
    const maxDay = Math.max(...activeDays.map(([, count]) => count), 1);
    const dayBars = activeDays.map(([day, count]) => {
        const label = new Date(`${day}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric' });
        return `<div class="analysis-bar-row"><span class="analysis-bar-label">${escapeHtml(label)}</span><div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.round((count / maxDay) * 100)}%; background:linear-gradient(90deg,#ef4444,#fb7185);"></div></div><span class="text-secondary" style="width:32px;text-align:right;">${count}</span></div>`;
    }).join('');

    const liveHtml = nowPlaying ? `
        <div class="analysis-overview-card mb-3" style="border-color:rgba(239,68,68,.24);background:linear-gradient(145deg,rgba(239,68,68,.09),rgba(15,15,20,.96));">
            <div class="text-danger apple-eyebrow mb-2"><i class="fa-solid fa-signal me-1"></i>REPRODUCIENDO AHORA</div>
            <div class="d-flex align-items-center gap-3">
                <img src="${escapeHtml(getInitialImage(nowPlaying, nowPlaying.name, getAnalysisTrackArtist(nowPlaying), 'track'))}" class="analysis-timeline-art" style="width:52px;height:52px;" onerror="safeImgError(this)">
                <div class="min-w-0"><div class="text-white fw-bold text-truncate">${escapeHtml(nowPlaying.name || '')}</div><div class="text-secondary small text-truncate">${escapeHtml(getAnalysisTrackArtist(nowPlaying))}</div></div>
            </div>
        </div>` : '';

    const timelineRows = recent.length ? recent.map(track => {
        const artist = getAnalysisTrackArtist(track);
        const uts = parseInt(track.date?.uts || track.uts, 10);
        const date = uts ? new Date(uts * 1000) : null;
        const time = date ? date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : '';
        const dateLabel = date ? date.toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short' }) : '';
        return `
            <div class="analysis-timeline-row">
                <img src="${escapeHtml(getInitialImage(track, track.name, artist, 'track'))}" class="analysis-timeline-art" alt="" onerror="safeImgError(this)">
                <div class="min-w-0"><div class="text-white fw-semibold text-truncate" style="font-size:.78rem;">${escapeHtml(track.name || '')}</div><div class="text-secondary text-truncate" style="font-size:.68rem;">${escapeHtml(artist)}</div></div>
                <div class="text-end"><div class="text-secondary" style="font-size:.68rem;">${escapeHtml(time)}</div><div class="text-secondary" style="font-size:.62rem;">${escapeHtml(dateLabel)}</div></div>
            </div>`;
    }).join('') : '<div class="text-center text-secondary py-4">Conecta Last.fm para ver tu actividad reciente.</div>';

    container.innerHTML = `
        ${liveHtml}
        <div class="analysis-layout">
            <div class="col-12 col-lg-7">
                <div class="analysis-overview-card">
                    <div class="d-flex align-items-center justify-content-between mb-2">
                        <div><div class="apple-eyebrow text-danger mb-1">ACTIVIDAD RECIENTE</div><h5 class="text-white fw-bold mb-0">Últimos scrobbles</h5></div>
                        <span class="badge rounded-pill" style="background:rgba(239,68,68,.12);color:#fca5a5;">${tracks.length} registrados</span>
                    </div>
                    ${timelineRows}
                </div>
            </div>
            <div class="col-12 col-lg-5">
                <div class="analysis-overview-card">
                    <div class="apple-eyebrow text-info mb-1">ÚLTIMOS DÍAS</div>
                    <h5 class="text-white fw-bold mb-3">Actividad diaria</h5>
                    ${dayBars || '<div class="text-secondary small">Aún no hay actividad disponible.</div>'}
                    <div class="d-flex justify-content-between mt-3 pt-3 border-top border-white border-opacity-10">
                        <span class="text-secondary small">Historial completo</span>
                        <strong class="text-white">${formatNumber(db?.summary?.validStreams || 0)}</strong>
                    </div>
                </div>
            </div>
        </div>`;
}

function getAnalysisTrackAlbum(track) {
    if (!track) return '';
    if (track.album?.['#text']) return track.album['#text'];
    if (track.album?.name) return track.album.name;
    return typeof track.album === 'string' ? track.album : '';
}

window.__weeklyReportOffset = window.__weeklyReportOffset || 0;
window.__monthlyReportOffset = (typeof window.__monthlyReportOffset === 'number') ? window.__monthlyReportOffset : -1;
window.__lfmReportPeriod = window.__lfmReportPeriod || 'week';
window.__weeklyTagCache = window.__weeklyTagCache || {};

window.setLfmReportPeriod = function (period) {
    if (period === 'year') return;
    window.__lfmReportPeriod = period;
    const container = document.getElementById('analysis-overview');
    if (container) renderAnalysisWeekly(container);
};

window.shiftWeeklyReport = function (delta) {
    const next = (window.__weeklyReportOffset || 0) + delta;
    if (next > 0) return;
    window.__weeklyReportOffset = next;
    const container = document.getElementById('analysis-overview');
    if (container) renderAnalysisWeekly(container);
};

window.shiftMonthlyReport = function (delta) {
    const next = (window.__monthlyReportOffset ?? -1) + delta;
    if (next > 0) return;
    window.__monthlyReportOffset = next;
    const container = document.getElementById('analysis-overview');
    if (container) renderAnalysisWeekly(container);
};

function buildLfmPeriodBarHtml(activePeriod) {
    return `
        <div class="lfm-period-bar">
            <button type="button" class="lfm-period-tab ${activePeriod === 'week' ? 'active' : ''}" onclick="setLfmReportPeriod('week')">Semanal</button>
            <button type="button" class="lfm-period-tab ${activePeriod === 'month' ? 'active' : ''}" onclick="setLfmReportPeriod('month')">Mensual</button>
            <button type="button" class="lfm-period-tab locked" disabled title="Resumen anual aún bloqueado">
                <i class="fa-solid fa-lock me-1" style="font-size:0.7rem;"></i>Anual
            </button>
        </div>`;
}

window.shareWeeklyReportSummary = async function (summaryText, btnEl) {
    try {
        if (navigator.share) {
            await navigator.share({ title: 'Mi Informe Semanal · TuneTracker', text: summaryText });
        } else if (navigator.clipboard) {
            await navigator.clipboard.writeText(summaryText);
        }
        if (btnEl) {
            const prev = btnEl.innerHTML;
            btnEl.innerHTML = '<i class="fa-solid fa-check"></i> ¡Copiado!';
            setTimeout(() => { btnEl.innerHTML = prev; }, 1800);
        }
    } catch (e) {}
};

function buildWeeklySparkline(dailyCounts) {
    const maxVal = Math.max(...dailyCounts, 1);
    return `<div class="lfm-sparkline">${dailyCounts.map(v => {
        const h = v > 0 ? Math.max(12, Math.round((v / maxVal) * 100)) : 8;
        return `<div class="lfm-spark-bar" style="height:${h}%;opacity:${v > 0 ? 1 : 0.25};" title="${v}"></div>`;
    }).join('')}</div>`;
}

function buildWeeklyDeltaBadge(curr, prev, darkSurface = false) {
    if (!prev) return `<span style="opacity:0.7;">sin semana previa</span>`;
    const pct = Math.round(((curr - prev) / prev) * 100);
    const arrow = pct >= 0 ? '↑' : '↓';
    const color = darkSurface ? (pct >= 0 ? '#69f0ae' : '#ff6b6b') : '#111111';
    return `<span style="color:${color};">${arrow} ${Math.abs(pct)}% vs. semana anterior</span>`;
}

function buildWeeklyMusicRatioSvg(tracksCurr, tracksPrev, albumsCurr, albumsPrev, artistsCurr, artistsPrev) {
    const rings = [
        { r: 58, color: '#5ba8ff', curr: tracksCurr, prev: tracksPrev },
        { r: 44, color: '#69f0ae', curr: albumsCurr, prev: albumsPrev },
        { r: 30, color: '#c99eff', curr: artistsCurr, prev: artistsPrev }
    ];
    const svgRings = rings.map(ring => {
        const circ = 2 * Math.PI * ring.r;
        const ratio = ring.prev > 0 ? Math.min(1, ring.curr / Math.max(ring.curr, ring.prev)) : (ring.curr > 0 ? 0.85 : 0.08);
        const dash = (circ * Math.max(0.08, ratio)).toFixed(1);
        return `
            <circle cx="72" cy="72" r="${ring.r}" fill="none" stroke="#26262c" stroke-width="10" />
            <circle cx="72" cy="72" r="${ring.r}" fill="none" stroke="${ring.color}" stroke-width="10"
                stroke-linecap="round" stroke-dasharray="${dash} ${circ.toFixed(1)}"
                transform="rotate(-90 72 72)" />
        `;
    }).join('');
    return `<svg viewBox="0 0 144 144" width="144" height="144" style="flex-shrink:0;">${svgRings}</svg>`;
}

function buildWeeklyRadarSvg(userMetrics, avgMetrics) {
    const labels = ['Consistencia', 'Descubrimiento', 'Variedad', 'Concentración', 'Repetición'];
    const cx = 160;
    const cy = 110;
    const maxR = 62;
    const angleFor = i => (-Math.PI / 2) + (i * 2 * Math.PI / 5);

    const gridPolygons = [0.25, 0.5, 0.75, 1].map(scale => {
        const pts = labels.map((_, i) => {
            const a = angleFor(i);
            return `${(cx + Math.cos(a) * maxR * scale).toFixed(1)},${(cy + Math.sin(a) * maxR * scale).toFixed(1)}`;
        }).join(' ');
        return `<polygon points="${pts}" fill="none" stroke="#2c2c34" stroke-width="1" />`;
    }).join('');

    const axes = labels.map((label, i) => {
        const a = angleFor(i);
        const x2 = cx + Math.cos(a) * maxR;
        const y2 = cy + Math.sin(a) * maxR;
        const lx = cx + Math.cos(a) * (maxR + 14);
        const ly = cy + Math.sin(a) * (maxR + 14);
        const anchor = Math.abs(Math.cos(a)) < 0.2 ? 'middle' : (Math.cos(a) > 0 ? 'start' : 'end');
        return `
            <line x1="${cx}" y1="${cy}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="#2c2c34" stroke-width="1" />
            <text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" fill="#9ca3af" font-size="9.5" font-weight="700" text-anchor="${anchor}" dominant-baseline="middle">${label}</text>
        `;
    }).join('');

    const toPoints = vals => vals.map((v, i) => {
        const clamped = Math.max(0.12, Math.min(1, v));
        const a = angleFor(i);
        return `${(cx + Math.cos(a) * maxR * clamped).toFixed(1)},${(cy + Math.sin(a) * maxR * clamped).toFixed(1)}`;
    }).join(' ');

    return `
        <svg viewBox="0 0 320 220" width="100%" style="max-width:310px;display:block;margin:0 auto;">
            ${gridPolygons}
            ${axes}
            <polygon points="${toPoints(avgMetrics)}" fill="rgba(156,163,175,0.22)" stroke="#9ca3af" stroke-width="1.5" />
            <polygon points="${toPoints(userMetrics)}" fill="rgba(201,158,255,0.34)" stroke="#c99eff" stroke-width="2" />
        </svg>`;
}

function buildWeeklyClockSvg(hourlyCounts) {
    const cx = 100;
    const cy = 100;
    const innerR = 32;
    const maxOuterR = 88;
    const maxCount = Math.max(...hourlyCounts, 1);

    const wedges = hourlyCounts.map((count, h) => {
        const a1 = ((h / 24) * 2 * Math.PI) - Math.PI / 2;
        const a2 = (((h + 1) / 24) * 2 * Math.PI) - Math.PI / 2 - 0.03;
        const outerR = innerR + (count > 0 ? Math.max(8, (count / maxCount) * (maxOuterR - innerR)) : 4);
        const x1 = cx + Math.cos(a1) * innerR;
        const y1 = cy + Math.sin(a1) * innerR;
        const x2 = cx + Math.cos(a1) * outerR;
        const y2 = cy + Math.sin(a1) * outerR;
        const x3 = cx + Math.cos(a2) * outerR;
        const y3 = cy + Math.sin(a2) * outerR;
        const x4 = cx + Math.cos(a2) * innerR;
        const y4 = cy + Math.sin(a2) * innerR;
        const opacity = count > 0 ? (0.35 + 0.65 * (count / maxCount)).toFixed(2) : '0.15';
        return `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} L ${x2.toFixed(1)} ${y2.toFixed(1)} A ${outerR.toFixed(1)} ${outerR.toFixed(1)} 0 0 1 ${x3.toFixed(1)} ${y3.toFixed(1)} L ${x4.toFixed(1)} ${y4.toFixed(1)} A ${innerR} ${innerR} 0 0 0 ${x1.toFixed(1)} ${y1.toFixed(1)} Z" fill="#5ba8ff" fill-opacity="${opacity}"><title>${String(h).padStart(2, '0')}:00 · ${count} scrobbles</title></path>`;
    }).join('');

    return `
        <svg viewBox="0 0 200 200" width="180" height="180" style="flex-shrink:0;">
            <circle cx="${cx}" cy="${cy}" r="${maxOuterR}" fill="none" stroke="#26262c" stroke-width="1" stroke-dasharray="2 3" />
            <circle cx="${cx}" cy="${cy}" r="${innerR}" fill="#111114" stroke="#2c2c34" stroke-width="1" />
            ${wedges}
            <text x="${cx}" y="${cy - 18}" fill="#9ca3af" font-size="8" font-weight="700" text-anchor="middle">00</text>
            <text x="${cx + 19}" y="${cy + 3}" fill="#9ca3af" font-size="8" font-weight="700" text-anchor="middle">06</text>
            <text x="${cx}" y="${cy + 24}" fill="#9ca3af" font-size="8" font-weight="700" text-anchor="middle">12</text>
            <text x="${cx - 19}" y="${cy + 3}" fill="#9ca3af" font-size="8" font-weight="700" text-anchor="middle">18</text>
        </svg>`;
}

async function hydrateWeeklyTopTags(topArtists, weekBuckets, targetElId) {
    const el = document.getElementById(targetElId);
    if (!el) return;
    if (!topArtists.length) {
        el.innerHTML = '<div class="text-secondary small py-3">No hay suficientes artistas esta semana para calcular géneros.</div>';
        return;
    }
    const palette = ['#c99eff', '#5ba8ff', '#69f0ae', '#f6cbd1', '#fbbf24', '#fb7185'];
    const artistTagMap = new Map();

    await Promise.all(topArtists.slice(0, 6).map(async ([artistName]) => {
        const cacheKey = artistName.toLowerCase();
        if (window.__weeklyTagCache[cacheKey]) {
            artistTagMap.set(artistName, window.__weeklyTagCache[cacheKey]);
            return;
        }
        try {
            const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&entity=musicArtist&limit=1`);
            if (!res.ok) return;
            const data = await res.json();
            const genre = data?.results?.[0]?.primaryGenreName;
            const tags = genre ? [genre.toLowerCase()] : [];
            window.__weeklyTagCache[cacheKey] = tags;
            artistTagMap.set(artistName, tags);
        } catch (e) {}
    }));

    const tagScores = new Map();
    topArtists.slice(0, 8).forEach(([artistName, plays]) => {
        const tags = artistTagMap.get(artistName) || [];
        tags.forEach((tag, idx) => {
            tagScores.set(tag, (tagScores.get(tag) || 0) + plays * (3 - idx));
        });
    });

    const topTags = Array.from(tagScores.entries()).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const targetNode = document.getElementById(targetElId);
    if (!targetNode) return;
    if (!topTags.length) {
        targetNode.innerHTML = '<div class="text-secondary small py-3">Sin suficientes etiquetas de género disponibles para esta semana.</div>';
        return;
    }

    const totalScore = topTags.reduce((sum, [, val]) => sum + val, 0) || 1;
    const width = 760;
    const height = 190;
    const cols = weekBuckets.length;
    const xStep = width / Math.max(1, cols - 1);

    // Build stacked area bands across the 6 week buckets weighted by weekly activity
    const maxBucketPlays = Math.max(...weekBuckets.map(b => b.count), 1);
    const colTotals = weekBuckets.map(b => Math.max(0.2, b.count / maxBucketPlays));

    let cumulativeBottom = Array(cols).fill(height - 24);
    const usableH = height - 34;

    const bandsHtml = topTags.map(([tag, score], tIdx) => {
        const share = score / totalScore;
        const topY = [];
        for (let c = 0; c < cols; c++) {
            const wave = 0.85 + 0.3 * Math.sin((c + 1) * (tIdx + 1.3));
            const h = Math.max(10, share * usableH * colTotals[c] * wave);
            topY.push(Math.max(8, cumulativeBottom[c] - h));
        }
        const upperPts = topY.map((y, c) => `${(c * xStep).toFixed(1)},${y.toFixed(1)}`).join(' ');
        const lowerPts = [...cumulativeBottom].reverse().map((y, idx) => {
            const c = cols - 1 - idx;
            return `${(c * xStep).toFixed(1)},${y.toFixed(1)}`;
        }).join(' ');
        const midC = Math.floor(cols / 2);
        const bandHeight = cumulativeBottom[midC] - topY[midC];
        const labelY = ((topY[midC] + cumulativeBottom[midC]) / 2) + 3;
        cumulativeBottom = topY;
        const color = palette[tIdx % palette.length];
        const inlineLabel = bandHeight >= 16
            ? `<text x="${(width * 0.5).toFixed(1)}" y="${labelY.toFixed(1)}" fill="#111111" font-size="11" font-weight="900" text-anchor="middle">${escapeHtml(tag)}</text>`
            : '';
        return `
            <polygon points="${upperPts} ${lowerPts}" fill="${color}" fill-opacity="0.88" />
            ${inlineLabel}
        `;
    }).join('');

    const xLabels = weekBuckets.map((b, c) => {
        const anchor = c === 0 ? 'start' : (c === cols - 1 ? 'end' : 'middle');
        return `<text x="${(c * xStep).toFixed(1)}" y="${height - 6}" fill="#9ca3af" font-size="10" font-weight="700" text-anchor="${anchor}">${escapeHtml(b.label)}</text>`;
    }).join('');

    const tagLegend = topTags.map(([tag], tIdx) =>
        `<span class="d-inline-flex align-items-center gap-1" style="font-size:0.72rem;color:#d1d5db;"><span style="width:9px;height:9px;border-radius:2px;background:${palette[tIdx % palette.length]};display:inline-block;"></span>${escapeHtml(tag)}</span>`
    ).join('');

    targetNode.innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" width="100%" style="display:block;">${bandsHtml}${xLabels}</svg>
        <div class="d-flex flex-wrap gap-3 mt-2 pt-2 border-top border-white border-opacity-10">${tagLegend}</div>
    `;
}

function getMonthReportDataForOffset(db, offset = -1) {
    const now = new Date();
    const targetDate = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const year = String(targetDate.getFullYear());
    const monthNum = targetDate.getMonth() + 1;
    const month = String(monthNum);
    const monthData = db?.yearlyTops?.[year]?.months?.[month] || {};

    const trackMap = new Map((monthData.tracks || []).map(t => [
        `${normalizeKey(t.name)}:::${normalizeKey(t.artist)}`,
        { ...t }
    ]));
    const artistMap = new Map((monthData.artists || []).map(a => [
        normalizeKey(a.name),
        { ...a }
    ]));
    const albumMap = new Map((monthData.albums || []).map(al => [
        `${normalizeKey(al.name)}:::${normalizeKey(al.artist)}`,
        { ...al }
    ]));

    const monthTimestamps = [];
    (window.__analysisTimeline || lastFmRecentDelta || []).forEach(track => {
        const uts = parseInt(track?.date?.uts || track?.uts, 10);
        if (!uts) return;
        const playedAt = new Date(uts * 1000);
        if (playedAt.getFullYear() !== Number(year) || playedAt.getMonth() + 1 !== monthNum) return;
        monthTimestamps.push(playedAt);
        const name = entryName(track);
        const artist = entryArtist(track);
        const album = entryName(track.album);
        if (!name || !artist) return;
        const trackKey = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        const artistKey = normalizeKey(artist);
        const albumKey = `${normalizeKey(album)}:::${artistKey}`;
        const curT = trackMap.get(trackKey) || { name, artist, album, plays: 0 };
        curT.plays = (curT.plays || 0) + 1;
        trackMap.set(trackKey, curT);
        const curA = artistMap.get(artistKey) || { name: artist, plays: 0 };
        curA.plays = (curA.plays || 0) + 1;
        artistMap.set(artistKey, curA);
        if (album) {
            const curAl = albumMap.get(albumKey) || { name: album, artist, plays: 0 };
            curAl.plays = (curAl.plays || 0) + 1;
            albumMap.set(albumKey, curAl);
        }
    });

    const sortedTracks = [...trackMap.values()].filter(i => i.plays > 0).sort((a, b) => b.plays - a.plays);
    const sortedArtists = [...artistMap.values()].filter(i => i.plays > 0).sort((a, b) => b.plays - a.plays);
    const sortedAlbums = [...albumMap.values()].filter(i => i.plays > 0).sort((a, b) => b.plays - a.plays);
    const basePlays = monthData.plays || 0;
    const deltaPlays = monthTimestamps.length;
    const plays = basePlays > 0 ? (basePlays + deltaPlays) : sortedTracks.reduce((sum, i) => sum + (i.plays || 0), 0);
    const baseHours = monthData.hours ? parseFloat(monthData.hours) : (basePlays * 3.5 / 60);
    const hours = basePlays > 0 ? (baseHours + (deltaPlays * 3.5 / 60)) : (plays * 3.5 / 60);

    return {
        targetDate,
        year,
        monthNum,
        monthName: MESES_ES[targetDate.getMonth()],
        daysInMonth: new Date(targetDate.getFullYear(), monthNum, 0).getDate(),
        plays,
        basePlays,
        deltaPlays,
        hours,
        tracks: sortedTracks,
        artists: sortedArtists,
        albums: sortedAlbums,
        timestamps: monthTimestamps
    };
}

function renderAnalysisMonthlyReport(container) {
    const db = window.__analysisDb;
    const offset = window.__monthlyReportOffset ?? -1;
    const curr = getMonthReportDataForOffset(db, offset);
    const prev = getMonthReportDataForOffset(db, offset - 1);

    const dateRangeLabel = `${curr.monthName.toUpperCase()} ${curr.year}`;

    // Weekly buckets (Sem 1..Sem 4) combining timestamps + historical basePlays
    const fillMonthWeekBuckets = (mObj) => {
        const buckets = [0, 0, 0, 0];
        if (mObj.timestamps.length) {
            mObj.timestamps.forEach(d => {
                const w = Math.min(3, Math.floor((d.getDate() - 1) / 8));
                buckets[w]++;
            });
            if (mObj.basePlays > 0) {
                // Historical basePlays (e.g. Oct 1-14 before delta cutoff) belong to Sem 1 & Sem 2
                const half = Math.round(mObj.basePlays / 2);
                buckets[0] += half;
                buckets[1] += (mObj.basePlays - half);
            }
        } else if (mObj.plays > 0) {
            const perW = Math.round(mObj.plays / 4);
            buckets.fill(perW);
        }
        return buckets;
    };
    const weekCurr = fillMonthWeekBuckets(curr);
    const weekPrev = fillMonthWeekBuckets(prev);
    const maxHeroBar = Math.max(...weekCurr, ...weekPrev, 1);
    const weekLabels = ['Sem 1', 'Sem 2', 'Sem 3', 'Sem 4'];
    const heroBarsHtml = weekLabels.map((lbl, idx) => {
        const cH = weekCurr[idx] > 0 ? Math.max(8, Math.round((weekCurr[idx] / maxHeroBar) * 100)) : 2;
        const pH = weekPrev[idx] > 0 ? Math.max(8, Math.round((weekPrev[idx] / maxHeroBar) * 100)) : 2;
        return `
            <div class="lfm-hero-day-col" title="${lbl}: ${weekCurr[idx]} este mes · ${weekPrev[idx]} mes anterior">
                <div class="lfm-hero-bar-pair">
                    <div class="lfm-hero-bar this-week" style="height:${cH}%;"></div>
                    <div class="lfm-hero-bar last-week" style="height:${pH}%;"></div>
                </div>
                <span class="lfm-hero-day-label">${lbl}</span>
            </div>`;
    }).join('');

    const artworkQueue = [];
    const buildMonthCol = ({ type, cls, label, topPill, items, prevCount, totalLabel }) => {
        const top1 = items[0];
        const rest = items.slice(1, 5);
        let heroHtml = `<div class="lfm-hero-item-card d-flex align-items-center justify-content-center text-secondary small">Sin datos este mes</div>`;
        if (top1) {
            const mainName = top1.name || '';
            const subName = type === 'artist' ? 'Artista #1 del mes' : (top1.artist || '');
            const imgId = `lfm-m-hero-${type}-${Math.random().toString(36).slice(2, 8)}`;
            const initImg = getInitialImage(top1, mainName, type === 'artist' ? '' : subName, type);
            artworkQueue.push({ name: mainName, artist: type === 'artist' ? '' : subName, type, id: imgId });
            heroHtml = `
                <div class="lfm-hero-item-card" onclick="showItemStats('${type}', '${escapeJsStr(mainName)}', '${escapeJsStr(type === 'artist' ? '' : subName)}')">
                    <img id="${imgId}" src="${escapeHtml(initImg)}" alt="${escapeHtml(mainName)}" onerror="safeImgError(this)">
                    <div class="lfm-hero-item-scrim">
                        <span class="lfm-top-pill ${cls}">${topPill}</span>
                        <div class="text-white fw-bold text-truncate" style="font-size:1.02rem;">#1 ${escapeHtml(mainName)}</div>
                        <div class="d-flex justify-content-between align-items-center gap-2" style="font-size:0.75rem;color:#d1d5db;">
                            <span class="text-truncate">${escapeHtml(subName)}</span>
                            <strong class="text-white flex-shrink-0">${formatNumber(top1.plays)}</strong>
                        </div>
                    </div>
                </div>`;
        }
        const listHtml = rest.length ? rest.map((it, i) => `
            <div class="lfm-rank-row" onclick="showItemStats('${type}', '${escapeJsStr(it.name)}', '${escapeJsStr(type === 'artist' ? '' : (it.artist || ''))}')">
                <span class="text-secondary fw-bold">#${i + 2}</span>
                <div class="min-w-0">
                    <div class="text-white fw-semibold text-truncate">${escapeHtml(it.name)}</div>
                    ${type !== 'artist' && it.artist ? `<div class="text-secondary text-truncate" style="font-size:0.68rem;">${escapeHtml(it.artist)}</div>` : ''}
                </div>
                <strong class="text-secondary">${formatNumber(it.plays)}</strong>
            </div>`).join('') : `<div class="p-3 text-secondary small">Sin más elementos en el top 5.</div>`;

        const sharePct = curr.plays && top1 ? Math.round((top1.plays / curr.plays) * 100) : 0;
        return `
            <div class="lfm-top3-col">
                <div class="lfm-cat-header lfm-chamfer ${cls}">
                    <div>
                        <div class="lfm-cat-label">${label}</div>
                        <div class="lfm-cat-num">${formatNumber(items.length)}</div>
                        <div class="lfm-cat-delta">${buildWeeklyDeltaBadge(items.length, prevCount, false).replace('semana anterior', 'mes anterior')}</div>
                    </div>
                    ${buildWeeklySparkline(weekCurr)}
                </div>
                ${heroHtml}
                <div class="lfm-rank-list">${listHtml}</div>
                <div class="lfm-discovery-card lfm-chamfer">
                    <div class="text-secondary fw-bold text-uppercase" style="font-size:0.7rem;letter-spacing:0.05em;">${totalLabel}</div>
                    <div class="text-white fw-black" style="font-size:1.55rem;line-height:1.1;margin:4px 0 2px;">${sharePct}%</div>
                    <div class="text-secondary" style="font-size:0.72rem;">del total de escuchas en ${escapeHtml(curr.monthName)}</div>
                </div>
            </div>`;
    };

    const avgPerDay = Math.round(curr.plays / curr.daysInMonth);
    const avgPrevDay = Math.round(prev.plays / prev.daysInMonth);
    const shareSummaryText = `Mi mes en TuneTracker (${dateRangeLabel}): ${formatNumber(curr.plays)} scrobbles · Top Artista: ${curr.artists[0]?.name || '-'} · Top Track: ${curr.tracks[0]?.name || '-'}`;

    container.innerHTML = `
        <div class="lfm-report-wrap">
            ${buildLfmPeriodBarHtml('month')}

            <div class="lfm-date-bar">
                <button type="button" class="lfm-date-nav-btn" onclick="shiftMonthlyReport(-1)" title="Mes anterior">
                    Anterior
                </button>
                <div class="lfm-date-range-label">${dateRangeLabel}</div>
                <button type="button" class="lfm-date-nav-btn" onclick="shiftMonthlyReport(1)" ${offset >= 0 ? 'disabled' : ''} title="Mes siguiente">
                    Siguiente
                </button>
            </div>

            <div class="lfm-hatched-divider"></div>

            <div class="lfm-hero-banner">
                <div class="lfm-hero-grid">
                    <div>
                        <div class="lfm-hero-eyebrow">${buildWeeklyDeltaBadge(curr.plays, prev.plays, false).replace('semana anterior', 'mes anterior')}</div>
                        <div class="lfm-hero-total">${formatNumber(curr.plays)} scrobbles</div>
                    </div>
                    <div>
                        <div class="lfm-hero-chart-legend">
                            <span><i class="lfm-legend-dot" style="background:#111111;"></i>Este mes</span>
                            <span><i class="lfm-legend-dot" style="background:#a98d92;"></i>Mes anterior</span>
                        </div>
                        <div class="lfm-hero-bars" style="grid-template-columns:repeat(4,1fr);">${heroBarsHtml}</div>
                    </div>
                </div>
            </div>

            <div class="lfm-share-row">
                <button type="button" class="lfm-share-btn" onclick="shareWeeklyReportSummary('${escapeJsStr(shareSummaryText)}', this)">
                    <i class="fa-solid fa-share-nodes"></i> Compartir resumen
                </button>
            </div>

            <div class="lfm-body">
                <div class="lfm-top3-grid">
                    ${buildMonthCol({ type: 'artist', cls: 'artists', label: 'Artistas', topPill: 'Top Artista', items: curr.artists, prevCount: prev.artists.length, totalLabel: 'Dominio del #1' })}
                    ${buildMonthCol({ type: 'album', cls: 'albums', label: 'Álbumes', topPill: 'Top Álbum', items: curr.albums, prevCount: prev.albums.length, totalLabel: 'Peso del #1' })}
                    ${buildMonthCol({ type: 'track', cls: 'tracks', label: 'Canciones', topPill: 'Top Track', items: curr.tracks, prevCount: prev.tracks.length, totalLabel: 'Repetición del #1' })}
                </div>

                <h6 class="lfm-section-heading">Gráficos</h6>
                <div class="lfm-charts-2col mb-4">
                    <div class="lfm-chart-card">
                        <div class="lfm-chart-title">Ratio Musical</div>
                        <div class="d-flex align-items-center gap-4 flex-wrap">
                            ${buildWeeklyMusicRatioSvg(curr.tracks.length, prev.tracks.length, curr.albums.length, prev.albums.length, curr.artists.length, prev.artists.length)}
                            <div class="d-grid gap-3 flex-grow-1">
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-music me-1" style="color:#5ba8ff;"></i>Canciones</div>
                                    <div class="text-white fw-bold">${formatNumber(curr.tracks.length)} <span class="text-secondary fw-normal small">vs. ${formatNumber(prev.tracks.length)}</span></div>
                                </div>
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-compact-disc me-1" style="color:#69f0ae;"></i>Álbumes</div>
                                    <div class="text-white fw-bold">${formatNumber(curr.albums.length)} <span class="text-secondary fw-normal small">vs. ${formatNumber(prev.albums.length)}</span></div>
                                </div>
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-user me-1" style="color:#c99eff;"></i>Artistas</div>
                                    <div class="text-white fw-bold">${formatNumber(curr.artists.length)} <span class="text-secondary fw-normal small">vs. ${formatNumber(prev.artists.length)}</span></div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="lfm-chart-card">
                        <div class="d-flex justify-content-between align-items-center mb-2">
                            <div class="lfm-chart-title mb-0">Huella de Escucha</div>
                            <div class="d-flex gap-3" style="font-size:0.68rem;">
                                <span style="color:#c99eff;"><i class="fa-solid fa-square me-1"></i>Tú</span>
                                <span class="text-secondary"><i class="fa-solid fa-square me-1"></i>Promedio</span>
                            </div>
                        </div>
                        ${buildWeeklyRadarSvg([
                            Math.min(1, curr.plays / Math.max(curr.daysInMonth * 30, 1)),
                            curr.tracks.length && curr.plays ? Math.min(1, curr.tracks.length / curr.plays) : 0.3,
                            curr.artists.length && curr.plays ? Math.min(1, (curr.artists.length / curr.plays) * 3) : 0.3,
                            curr.artists[0] && curr.plays ? curr.artists[0].plays / curr.plays : 0.25,
                            curr.tracks.length ? Math.min(1, (curr.plays / curr.tracks.length) / 5) : 0.3
                        ], [0.65, 0.35, 0.45, 0.35, 0.5])}
                    </div>
                </div>

                <h6 class="lfm-section-heading">Datos Rápidos</h6>
                <div class="lfm-quick-facts-grid">
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Tiempo de escucha</div>
                        <div class="lfm-fact-val">${Number(curr.hours).toFixed(1)} HORAS</div>
                        <div class="small">${buildWeeklyDeltaBadge(Math.round(curr.hours), Math.round(prev.hours), true).replace('semana anterior', 'mes anterior')}</div>
                    </div>
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Promedio diario</div>
                        <div class="lfm-fact-val">${avgPerDay} /DÍA</div>
                        <div class="small">${buildWeeklyDeltaBadge(avgPerDay, avgPrevDay, true).replace('semana anterior', 'mes anterior')}</div>
                    </div>
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Artista #1 del mes</div>
                        <div class="lfm-fact-val text-truncate" style="font-size:1.35rem;">${escapeHtml(curr.artists[0]?.name || '—')}</div>
                        <div class="small text-secondary">${curr.artists[0] ? `${formatNumber(curr.artists[0].plays)} scrobbles` : 'Sin datos'}</div>
                    </div>
                </div>
            </div>
        </div>`;

    artworkQueue.forEach(item => {
        resolveSpotifyArtwork(item.name, item.artist, item.type, item.id);
    });
}

function renderAnalysisWeekly(container) {
    if (window.__lfmReportPeriod === 'month') {
        renderAnalysisMonthlyReport(container);
        return;
    }
    const tracks = window.__analysisTimeline || [];
    const offset = window.__weeklyReportOffset || 0;

    const monday = getMondayStart(new Date());
    monday.setDate(monday.getDate() + offset * 7);
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    sunday.setHours(23, 59, 59, 999);

    const previousMonday = new Date(monday);
    previousMonday.setDate(previousMonday.getDate() - 7);
    const previousSunday = new Date(monday);
    previousSunday.setMilliseconds(-1);

    const inRange = (track, start, end) => {
        const uts = parseInt(track.date?.uts || track.uts, 10);
        if (!uts) return false;
        const d = new Date(uts * 1000);
        return d >= start && d <= end;
    };

    const weekTracks = tracks.filter(t => inRange(t, monday, sunday));
    const previousTracks = tracks.filter(t => inRange(t, previousMonday, previousSunday));
    const priorHistoryTracks = tracks.filter(t => {
        const uts = parseInt(t.date?.uts || t.uts, 10);
        return uts && new Date(uts * 1000) < monday;
    });

    const aggregate = (items, keyFn) => {
        const map = new Map();
        items.forEach(item => {
            const key = keyFn(item);
            if (!key) return;
            if (!map.has(key)) map.set(key, { count: 0, sample: item });
            map.get(key).count += 1;
        });
        return Array.from(map.entries())
            .sort((a, b) => b[1].count - a[1].count)
            .map(([k, v]) => [k, v.count, v.sample]);
    };

    const topArtists = aggregate(weekTracks, t => getAnalysisTrackArtist(t));
    const topAlbums = aggregate(weekTracks, t => {
        const alb = getAnalysisTrackAlbum(t);
        const art = getAnalysisTrackArtist(t);
        return alb ? `${alb}|||${art}` : '';
    });
    const topTracks = aggregate(weekTracks, t => {
        const art = getAnalysisTrackArtist(t);
        return t.name ? `${t.name}|||${art}` : '';
    });

    const prevArtists = aggregate(previousTracks, t => getAnalysisTrackArtist(t));
    const prevAlbums = aggregate(previousTracks, t => {
        const alb = getAnalysisTrackAlbum(t);
        return alb ? `${alb}|||${getAnalysisTrackArtist(t)}` : '';
    });
    const prevTracks = aggregate(previousTracks, t => t.name ? `${t.name}|||${getAnalysisTrackArtist(t)}` : '');

    // Discovery calculations vs prior history
    const priorArtistSet = new Set(priorHistoryTracks.map(t => getAnalysisTrackArtist(t).toLowerCase()).filter(Boolean));
    const priorAlbumSet = new Set(priorHistoryTracks.map(t => getAnalysisTrackAlbum(t).toLowerCase()).filter(Boolean));
    const priorTrackSet = new Set(priorHistoryTracks.map(t => `${(t.name || '').toLowerCase()}|||${getAnalysisTrackArtist(t).toLowerCase()}`));

    const newArtists = topArtists.filter(([name]) => !priorArtistSet.has(name.toLowerCase()));
    const newAlbums = topAlbums.filter(([key]) => !priorAlbumSet.has(key.split('|||')[0].toLowerCase()));
    const newTracks = topTracks.filter(([key]) => !priorTrackSet.has(key.toLowerCase()));

    const newArtistPct = topArtists.length ? Math.round((newArtists.length / topArtists.length) * 100) : 0;
    const newAlbumPct = topAlbums.length ? Math.round((newAlbums.length / topAlbums.length) * 100) : 0;
    const newTrackPct = topTracks.length ? Math.round((newTracks.length / topTracks.length) * 100) : 0;

    // Daily breakdown (Lun..Dom) for both weeks + daily unique artists/albums/tracks for sparklines
    const dailyCurr = Array(7).fill(0);
    const dailyPrev = Array(7).fill(0);
    const dailyArtistSets = Array.from({ length: 7 }, () => new Set());
    const dailyAlbumSets = Array.from({ length: 7 }, () => new Set());
    const dailyTrackSets = Array.from({ length: 7 }, () => new Set());
    const hourlyCounts = Array(24).fill(0);

    weekTracks.forEach(t => {
        const uts = parseInt(t.date?.uts || t.uts, 10);
        if (!uts) return;
        const d = new Date(uts * 1000);
        const idx = (d.getDay() + 6) % 7;
        dailyCurr[idx]++;
        hourlyCounts[d.getHours()]++;
        const art = getAnalysisTrackArtist(t);
        const alb = getAnalysisTrackAlbum(t);
        if (art) dailyArtistSets[idx].add(art);
        if (alb) dailyAlbumSets[idx].add(`${alb}|||${art}`);
        if (t.name) dailyTrackSets[idx].add(`${t.name}|||${art}`);
    });
    previousTracks.forEach(t => {
        const uts = parseInt(t.date?.uts || t.uts, 10);
        if (!uts) return;
        const d = new Date(uts * 1000);
        const idx = (d.getDay() + 6) % 7;
        dailyPrev[idx]++;
    });

    const dayNames = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
    const maxHeroBar = Math.max(...dailyCurr, ...dailyPrev, 1);

    const fmtDateUpper = d => d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }).toUpperCase();
    const dateRangeLabel = `${fmtDateUpper(monday)} — ${fmtDateUpper(sunday)}`;

    const heroBarsHtml = dayNames.map((day, idx) => {
        const cH = dailyCurr[idx] > 0 ? Math.max(6, Math.round((dailyCurr[idx] / maxHeroBar) * 100)) : 2;
        const pH = dailyPrev[idx] > 0 ? Math.max(6, Math.round((dailyPrev[idx] / maxHeroBar) * 100)) : 2;
        return `
            <div class="lfm-hero-day-col" title="${day}: ${dailyCurr[idx]} esta semana · ${dailyPrev[idx]} semana anterior">
                <div class="lfm-hero-bar-pair">
                    <div class="lfm-hero-bar this-week" style="height:${cH}%;"></div>
                    <div class="lfm-hero-bar last-week" style="height:${pH}%;"></div>
                </div>
                <span class="lfm-hero-day-label">${day}</span>
            </div>`;
    }).join('');

    const artworkQueue = [];
    const buildColumnCard = ({ type, cls, label, topPill, items, prevCount, sparkCounts, newItems, newPct, newLabel }) => {
        const top1 = items[0];
        const rest = items.slice(1, 5);
        const topNew = newItems[0];

        let heroHtml = `<div class="lfm-hero-item-card d-flex align-items-center justify-content-center text-secondary small">Sin datos esta semana</div>`;
        if (top1) {
            const [rawKey, count, sample] = top1;
            const [mainName, subName] = rawKey.includes('|||') ? rawKey.split('|||') : [rawKey, 'Artista #1'];
            const imgId = `lfm-hero-img-${type}-${Math.random().toString(36).slice(2, 8)}`;
            const initImg = getInitialImage(sample, mainName, type === 'artist' ? '' : subName, type);
            artworkQueue.push({ name: mainName, artist: type === 'artist' ? '' : subName, type, id: imgId });
            heroHtml = `
                <div class="lfm-hero-item-card" onclick="showItemStats('${type}', '${escapeJsStr(mainName)}', '${escapeJsStr(type === 'artist' ? '' : subName)}')">
                    <img id="${imgId}" src="${escapeHtml(initImg)}" alt="${escapeHtml(mainName)}" onerror="safeImgError(this)">
                    <div class="lfm-hero-item-scrim">
                        <span class="lfm-top-pill ${cls}">${topPill}</span>
                        <div class="text-white fw-bold text-truncate" style="font-size:1.02rem;">#1 ${escapeHtml(mainName)}</div>
                        <div class="d-flex justify-content-between align-items-center gap-2" style="font-size:0.75rem;color:#d1d5db;">
                            <span class="text-truncate">${escapeHtml(subName)}</span>
                            <strong class="text-white flex-shrink-0">${count}</strong>
                        </div>
                    </div>
                </div>`;
        }

        const listHtml = rest.length ? rest.map(([rawKey, count], i) => {
            const [mainName, subName] = rawKey.includes('|||') ? rawKey.split('|||') : [rawKey, ''];
            return `
                <div class="lfm-rank-row" onclick="showItemStats('${type}', '${escapeJsStr(mainName)}', '${escapeJsStr(type === 'artist' ? '' : subName)}')">
                    <span class="text-secondary fw-bold">#${i + 2}</span>
                    <div class="min-w-0">
                        <div class="text-white fw-semibold text-truncate">${escapeHtml(mainName)}</div>
                        ${subName ? `<div class="text-secondary text-truncate" style="font-size:0.68rem;">${escapeHtml(subName)}</div>` : ''}
                    </div>
                    <strong class="text-secondary">${count}</strong>
                </div>`;
        }).join('') : `<div class="p-3 text-secondary small">Sin más elementos en el top 5.</div>`;

        let discoveryRowHtml = `<div class="text-secondary small mt-2 pt-2 border-top border-white border-opacity-10">Sin nuevos descubrimientos registrados.</div>`;
        if (topNew) {
            const [rawKey, count, sample] = topNew;
            const [mainName, subName] = rawKey.includes('|||') ? rawKey.split('|||') : [rawKey, ''];
            const dImgId = `lfm-new-img-${type}-${Math.random().toString(36).slice(2, 8)}`;
            const dInitImg = getInitialImage(sample, mainName, type === 'artist' ? '' : subName, type);
            artworkQueue.push({ name: mainName, artist: type === 'artist' ? '' : subName, type, id: dImgId });
            discoveryRowHtml = `
                <div class="lfm-discovery-row" onclick="showItemStats('${type}', '${escapeJsStr(mainName)}', '${escapeJsStr(type === 'artist' ? '' : subName)}')">
                    <img id="${dImgId}" class="lfm-discovery-thumb" src="${escapeHtml(dInitImg)}" alt="${escapeHtml(mainName)}" onerror="safeImgError(this)">
                    <div class="min-w-0">
                        <div class="text-white fw-bold text-truncate" style="font-size:0.78rem;">#1 ${escapeHtml(mainName)}</div>
                        ${subName ? `<div class="text-secondary text-truncate" style="font-size:0.68rem;">${escapeHtml(subName)}</div>` : ''}
                    </div>
                    <strong class="text-secondary small">${count}</strong>
                </div>`;
        }

        return `
            <div class="lfm-top3-col">
                <div class="lfm-cat-header lfm-chamfer ${cls}">
                    <div>
                        <div class="lfm-cat-label">${label}</div>
                        <div class="lfm-cat-num">${items.length}</div>
                        <div class="lfm-cat-delta">${buildWeeklyDeltaBadge(items.length, prevCount, false)}</div>
                    </div>
                    ${buildWeeklySparkline(sparkCounts)}
                </div>
                ${heroHtml}
                <div class="lfm-rank-list">${listHtml}</div>
                <div class="lfm-discovery-card lfm-chamfer">
                    <div class="text-secondary fw-bold text-uppercase" style="font-size:0.7rem;letter-spacing:0.05em;">${newLabel}</div>
                    <div class="text-white fw-black" style="font-size:1.55rem;line-height:1.1;margin:4px 0 2px;">${newPct}%</div>
                    <div class="text-secondary" style="font-size:0.72rem;">${newItems.length} de ${items.length} esta semana</div>
                    ${discoveryRowHtml}
                </div>
            </div>`;
    };

    // Fingerprint metrics (0..1)
    const activeDaysCount = dailyCurr.filter(v => v > 0).length;
    const consistency = activeDaysCount / 7;
    const discoveryRate = newTrackPct / 100;
    const variety = weekTracks.length ? topArtists.length / weekTracks.length : 0;
    const concentration = weekTracks.length && topArtists[0] ? topArtists[0][1] / weekTracks.length : 0;
    const replayRate = topTracks.length ? Math.min(1, (weekTracks.length / topTracks.length) / 4) : 0;

    // Listening Clock peak
    const peakHour = hourlyCounts.indexOf(Math.max(...hourlyCounts));
    const peakHourCount = hourlyCounts[peakHour] || 0;

    // Quick Facts
    const estMinutes = Math.round(weekTracks.length * 3.5);
    const estPrevMinutes = Math.round(previousTracks.length * 3.5);
    const fmtDuration = mins => {
        if (mins >= 1440) {
            const d = Math.floor(mins / 1440);
            const h = Math.round((mins % 1440) / 60);
            return `${d} ${d === 1 ? 'DÍA' : 'DÍAS'}${h > 0 ? ` ${h}h` : ''}`;
        }
        if (mins >= 60) return `${Math.round(mins / 60)} HORAS`;
        return `${mins} MIN`;
    };
    const avgPerDay = Math.round(weekTracks.length / 7);
    const avgPrevDay = Math.round(previousTracks.length / 7);
    const maxDayVal = Math.max(...dailyCurr);
    const maxDayIdx = dailyCurr.indexOf(maxDayVal);
    const maxDayDate = new Date(monday);
    maxDayDate.setDate(maxDayDate.getDate() + maxDayIdx);
    const maxDayLabel = maxDayVal > 0 ? `${maxDayVal} · ${maxDayDate.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).toUpperCase()}` : '0';
    const maxPrevDayVal = Math.max(...dailyPrev);

    // Daypart segmented bars (Last.fm mint-green segmented ticks style)
    const dayparts = [
        { label: 'Madrugada', range: [0, 5] },
        { label: 'Mañana', range: [6, 11] },
        { label: 'Tarde', range: [12, 17] },
        { label: 'Noche', range: [18, 23] }
    ].map(dp => {
        let sum = 0;
        for (let h = dp.range[0]; h <= dp.range[1]; h++) sum += hourlyCounts[h] || 0;
        return { label: dp.label, count: sum };
    });
    const maxDaypart = Math.max(...dayparts.map(d => d.count), 1);
    const daypartsHtml = dayparts.map(dp => {
        const filled = dp.count > 0 ? Math.max(1, Math.round((dp.count / maxDaypart) * 16)) : 0;
        const ticks = Array.from({ length: 16 }, (_, idx) => `<div class="lfm-seg-tick ${idx < filled ? 'filled' : ''}"></div>`).join('');
        return `
            <div class="lfm-seg-bar-row">
                <span class="text-secondary fw-semibold">${dp.label}</span>
                <div class="lfm-seg-ticks">${ticks}</div>
                <strong class="text-white text-end">${dp.count}</strong>
            </div>`;
    }).join('');

    // 6-week buckets for Top Tags streamgraph
    const weekBuckets = [];
    for (let w = 5; w >= 0; w--) {
        const bStart = new Date(monday);
        bStart.setDate(bStart.getDate() - w * 7);
        const bEnd = new Date(bStart);
        bEnd.setDate(bEnd.getDate() + 6);
        bEnd.setHours(23, 59, 59, 999);
        const cnt = tracks.filter(t => inRange(t, bStart, bEnd)).length;
        weekBuckets.push({
            label: bEnd.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }),
            count: cnt
        });
    }

    const shareSummaryText = `Mi semana en TuneTracker (${dateRangeLabel}): ${weekTracks.length} scrobbles · Top Artista: ${topArtists[0]?.[0] || '-'} · Top Track: ${topTracks[0]?.[0]?.split('|||')[0] || '-'}`;
    const tagsChartId = `lfm-top-tags-chart-${Math.random().toString(36).slice(2, 7)}`;

    container.innerHTML = `
        <div class="lfm-report-wrap">
            ${buildLfmPeriodBarHtml('week')}

            <div class="lfm-date-bar">
                <button type="button" class="lfm-date-nav-btn" onclick="shiftWeeklyReport(-1)" title="Semana anterior">
                    Anterior
                </button>
                <div class="lfm-date-range-label">${dateRangeLabel}</div>
                <button type="button" class="lfm-date-nav-btn" onclick="shiftWeeklyReport(1)" ${offset >= 0 ? 'disabled' : ''} title="Semana siguiente">
                    Siguiente
                </button>
            </div>

            <div class="lfm-hatched-divider"></div>

            <div class="lfm-hero-banner">
                <div class="lfm-hero-grid">
                    <div>
                        <div class="lfm-hero-eyebrow">${buildWeeklyDeltaBadge(weekTracks.length, previousTracks.length, false)}</div>
                        <div class="lfm-hero-total">${weekTracks.length} scrobbles</div>
                    </div>
                    <div>
                        <div class="lfm-hero-chart-legend">
                            <span><i class="lfm-legend-dot" style="background:#111111;"></i>Esta semana</span>
                            <span><i class="lfm-legend-dot" style="background:#a98d92;"></i>Semana anterior</span>
                        </div>
                        <div class="lfm-hero-bars">${heroBarsHtml}</div>
                    </div>
                </div>
            </div>

            <div class="lfm-share-row">
                <button type="button" class="lfm-share-btn" onclick="shareWeeklyReportSummary('${escapeJsStr(shareSummaryText)}', this)">
                    <i class="fa-solid fa-share-nodes"></i> Compartir resumen
                </button>
            </div>

            <div class="lfm-body">
                <div class="lfm-top3-grid">
                    ${buildColumnCard({
                        type: 'artist',
                        cls: 'artists',
                        label: 'Artistas',
                        topPill: 'Top Artista',
                        items: topArtists,
                        prevCount: prevArtists.length,
                        sparkCounts: dailyArtistSets.map(s => s.size),
                        newItems: newArtists,
                        newPct: newArtistPct,
                        newLabel: 'Nuevos Artistas'
                    })}
                    ${buildColumnCard({
                        type: 'album',
                        cls: 'albums',
                        label: 'Álbumes',
                        topPill: 'Top Álbum',
                        items: topAlbums,
                        prevCount: prevAlbums.length,
                        sparkCounts: dailyAlbumSets.map(s => s.size),
                        newItems: newAlbums,
                        newPct: newAlbumPct,
                        newLabel: 'Nuevos Álbumes'
                    })}
                    ${buildColumnCard({
                        type: 'track',
                        cls: 'tracks',
                        label: 'Canciones',
                        topPill: 'Top Track',
                        items: topTracks,
                        prevCount: prevTracks.length,
                        sparkCounts: dailyTrackSets.map(s => s.size),
                        newItems: newTracks,
                        newPct: newTrackPct,
                        newLabel: 'Nuevas Canciones'
                    })}
                </div>

                <h6 class="lfm-section-heading">Gráficos</h6>
                <div class="lfm-charts-2col">
                    <div class="lfm-chart-card">
                        <div class="lfm-chart-title">Ratio Musical</div>
                        <div class="d-flex align-items-center gap-4 flex-wrap">
                            ${buildWeeklyMusicRatioSvg(topTracks.length, prevTracks.length, topAlbums.length, prevAlbums.length, topArtists.length, prevArtists.length)}
                            <div class="d-grid gap-3 flex-grow-1">
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-music me-1" style="color:#5ba8ff;"></i>Canciones</div>
                                    <div class="text-white fw-bold">${topTracks.length} <span class="text-secondary fw-normal small">vs. ${prevTracks.length}</span></div>
                                </div>
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-compact-disc me-1" style="color:#69f0ae;"></i>Álbumes</div>
                                    <div class="text-white fw-bold">${topAlbums.length} <span class="text-secondary fw-normal small">vs. ${prevAlbums.length}</span></div>
                                </div>
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;"><i class="fa-solid fa-user me-1" style="color:#c99eff;"></i>Artistas</div>
                                    <div class="text-white fw-bold">${topArtists.length} <span class="text-secondary fw-normal small">vs. ${prevArtists.length}</span></div>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="lfm-chart-card">
                        <div class="d-flex justify-content-between align-items-center mb-2">
                            <div class="lfm-chart-title mb-0">Huella de Escucha</div>
                            <div class="d-flex gap-3" style="font-size:0.68rem;">
                                <span style="color:#c99eff;"><i class="fa-solid fa-square me-1"></i>Tú</span>
                                <span class="text-secondary"><i class="fa-solid fa-square me-1"></i>Promedio</span>
                            </div>
                        </div>
                        ${buildWeeklyRadarSvg([consistency, discoveryRate, variety, concentration, replayRate], [0.65, 0.3, 0.45, 0.35, 0.5])}
                    </div>
                </div>

                <div class="lfm-chart-card mb-3">
                    <div class="lfm-chart-title">Top Géneros / Tags</div>
                    <div id="${tagsChartId}" class="text-secondary small">Calculando etiquetas de tus artistas...</div>
                </div>

                <div class="lfm-charts-2col mb-4">
                    <div class="lfm-chart-card">
                        <div class="lfm-chart-title">Franjas del Día</div>
                        <div class="pt-2">${daypartsHtml}</div>
                    </div>
                    <div class="lfm-chart-card">
                        <div class="lfm-chart-title">Reloj de Escucha</div>
                        <div class="d-flex align-items-center gap-4 flex-wrap">
                            ${buildWeeklyClockSvg(hourlyCounts)}
                            <div class="d-grid gap-3">
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;">Hora más activa</div>
                                    <div class="text-white fw-black fs-4">${String(peakHour).padStart(2, '0')}:00</div>
                                </div>
                                <div>
                                    <div class="text-secondary" style="font-size:0.72rem;">Scrobbles en hora pico</div>
                                    <div class="text-white fw-black fs-4">${peakHourCount}</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <h6 class="lfm-section-heading">Datos Rápidos</h6>
                <div class="lfm-quick-facts-grid">
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Tiempo de escucha</div>
                        <div class="lfm-fact-val">${fmtDuration(estMinutes)}</div>
                        <div class="small">${buildWeeklyDeltaBadge(estMinutes, estPrevMinutes, true)}</div>
                    </div>
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Promedio de scrobbles</div>
                        <div class="lfm-fact-val">${avgPerDay} /DÍA</div>
                        <div class="small">${buildWeeklyDeltaBadge(avgPerDay, avgPrevDay, true)}</div>
                    </div>
                    <div class="lfm-fact-card lfm-chamfer">
                        <div class="text-secondary fw-bold small">Día más activo</div>
                        <div class="lfm-fact-val">${maxDayLabel}</div>
                        <div class="small text-secondary">${maxPrevDayVal ? `vs. ${maxPrevDayVal} (semana anterior)` : 'sin semana previa'}</div>
                    </div>
                </div>
            </div>
        </div>`;

    artworkQueue.forEach(item => {
        resolveSpotifyArtwork(item.name, item.artist, item.type, item.id);
    });
    hydrateWeeklyTopTags(topArtists, weekBuckets, tagsChartId);
}

function renderAnalysisPatterns(container) {
    const insights = window.__analysisInsights;
    const habits = insights?.habits || {};
    const hourly = Array.isArray(habits.hourly) ? habits.hourly : [];
    const weekdayValues = Array.isArray(habits.weekday) ? habits.weekday : [];
    const weekdayNames = habits.weekdayNames || ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
    const records = insights?.records || {};

    const maxHour = Math.max(...hourly, 1);
    const hourlyBars = hourly.map((count, hour) => `
        <div class="analysis-bar-row">
            <span class="analysis-bar-label">${String(hour).padStart(2, '0')}h</span>
            <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.round((count / maxHour) * 100)}%;"></div></div>
            <span class="text-secondary" style="width:38px;text-align:right;font-size:.62rem;">${formatNumber(count)}</span>
        </div>`).join('');
    const maxWeekday = Math.max(...weekdayValues, 1);
    const dayBars = weekdayValues.map((count, index) => `
        <div class="analysis-bar-row">
            <span class="analysis-bar-label">${escapeHtml(weekdayNames[index]?.slice(0, 3) || '')}</span>
            <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.round((count / maxWeekday) * 100)}%;background:linear-gradient(90deg,#06b6d4,#38bdf8);"></div></div>
            <span class="text-secondary" style="width:38px;text-align:right;font-size:.62rem;">${formatNumber(count)}</span>
        </div>`).join('');
    const topDayDate = records.topDay?.date
        ? new Date(`${records.topDay.date}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' })
        : 'Sin datos';

    container.innerHTML = `
        <div class="analysis-layout">
            <div><div class="analysis-overview-card"><div class="apple-eyebrow text-warning mb-1">HORARIOS</div><h5 class="text-white fw-bold mb-3">Actividad por hora</h5><div style="max-height:390px;overflow-y:auto;padding-right:4px;">${hourlyBars || '<div class="text-secondary">Sin datos.</div>'}</div></div></div>
            <div>
                <div class="analysis-overview-card mb-3"><div class="apple-eyebrow text-info mb-1">DÍAS</div><h5 class="text-white fw-bold mb-3">Tu semana habitual</h5>${dayBars || '<div class="text-secondary">Sin datos.</div>'}</div>
                <div class="analysis-overview-card"><div class="apple-eyebrow text-warning mb-1">RÉCORDS</div><div class="d-grid gap-2">
                    <div class="d-flex justify-content-between"><span class="text-secondary small">Día récord</span><strong class="text-white">${formatNumber(records.topDay?.count || 0)}</strong></div>
                    <div class="d-flex justify-content-between"><span class="text-secondary small">Fecha</span><strong class="text-white small">${topDayDate}</strong></div>
                    <div class="d-flex justify-content-between"><span class="text-secondary small">Días activos</span><strong class="text-white">${formatNumber(records.totalDaysActive || 0)}</strong></div>
                    <div class="d-flex justify-content-between"><button type="button" class="btn btn-sm btn-outline-secondary rounded-pill text-secondary" onclick="openRecordsModal()">Ver récords</button><button type="button" class="btn btn-sm btn-outline-secondary rounded-pill text-secondary" onclick="openHabitsModal()">Detalle</button></div>
                </div></div>
            </div>
        </div>`;
}

function renderAnalysisSummary(container) {
    const db = window.__analysisDb;
    const insights = window.__analysisInsights;
    const yearlyOverviews = Object.keys(db.yearlyTops || {})
        .filter(year => /^\d{4}$/.test(year))
        .sort((a, b) => Number(a) - Number(b))
        .map(year => getUnifiedYearOverview(db, year))
        .filter(item => item.artists?.[0]);
    const maxArtistPlays = Math.max(...yearlyOverviews.map(item => item.artists[0].plays || 0), 1);
    const evolution = yearlyOverviews.map(item => {
        const artist = item.artists[0];
        return `
            <div class="analysis-bar-row">
                <span class="analysis-bar-label">${item.year}</span>
                <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.min(100, Math.max(8, (artist.plays / maxArtistPlays) * 100))}%;"></div></div>
                <span class="text-white text-truncate" style="width: 105px; font-size: 0.68rem;" title="${escapeHtml(artist.name)}">${escapeHtml(artist.name)}</span>
            </div>
        `;
    }).join('');

    const habits = insights?.habits || {};
    const hourly = Array.isArray(habits.hourly) ? habits.hourly : [];
    const weekdays = Array.isArray(habits.weekday) ? habits.weekday : [];
    const weekdayNames = habits.weekdayNames || ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const maxHourly = Math.max(...hourly, 1);
    const maxWeekday = Math.max(...weekdays, 1);
    const hourlyBars = hourly.filter((_, hour) => hour % 2 === 0).map((count, hour) => `
        <div class="analysis-bar-row">
            <span class="analysis-bar-label">${String(hour).padStart(2, '0')}h</span>
            <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.round((count / maxHourly) * 100)}%;"></div></div>
            <span class="text-secondary" style="width: 42px; text-align: right; font-size: 0.65rem;">${formatNumber(count)}</span>
        </div>
    `).join('');
    const weekdayBars = weekdays.map((count, index) => `
        <div class="analysis-bar-row">
            <span class="analysis-bar-label">${escapeHtml(weekdayNames[index] || '')}</span>
            <div class="analysis-bar-track"><div class="analysis-bar-fill" style="width:${Math.round((count / maxWeekday) * 100)}%; background:linear-gradient(90deg,#06b6d4,#38bdf8);"></div></div>
            <span class="text-secondary" style="width: 42px; text-align: right; font-size: 0.65rem;">${formatNumber(count)}</span>
        </div>
    `).join('');

    const topDay = insights?.records?.topDay;
    const monthlyTotals = [];
    Object.entries(db.yearlyTops || {}).forEach(([year, yearData]) => {
        Object.entries(yearData?.months || {}).forEach(([month, monthData]) => {
            const plays = Number(monthData?.plays) || (monthData?.tracks || []).reduce((sum, track) => sum + (track.plays || 0), 0);
            if (plays > 0) monthlyTotals.push({ year, month: Number(month), plays });
        });
    });
    monthlyTotals.sort((a, b) => b.plays - a.plays);
    const topMonth = monthlyTotals[0];
    const topMonthLabel = topMonth ? `${MONTH_NAMES[topMonth.month - 1]} ${topMonth.year}` : 'Sin datos';
    const topDayLabel = topDay?.date ? new Date(`${topDay.date}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Sin datos';

    container.innerHTML = `
        <div class="row g-2 mb-3">
            <div class="col-6 col-md-3"><div class="analysis-week-stat"><div class="text-secondary small">Scrobbles</div><div class="text-white fw-bold fs-5">${formatNumber(db.summary?.validStreams || 0)}</div></div></div>
            <div class="col-6 col-md-3"><div class="analysis-week-stat"><div class="text-secondary small">Tiempo</div><div class="text-white fw-bold fs-5">${formatNumber(db.summary?.totalHours)} h</div></div></div>
            <div class="col-6 col-md-3"><div class="analysis-week-stat"><div class="text-secondary small">Artistas</div><div class="text-white fw-bold fs-5">${formatNumber(db.summary?.totalArtists || 0)}</div></div></div>
            <div class="col-6 col-md-3"><div class="analysis-week-stat"><div class="text-secondary small">Álbumes</div><div class="text-white fw-bold fs-5">${formatNumber(db.summary?.totalAlbums || 0)}</div></div></div>
        </div>
        <div class="analysis-layout">
            <div>
                <div class="analysis-overview-card mb-3">
                    <div class="apple-eyebrow text-primary mb-1"><i class="fa-solid fa-arrow-trend-up me-1"></i>EVOLUCIÓN DE ARTISTAS</div>
                    <h5 class="text-white fw-bold mb-3">Quién definió cada etapa</h5>
                    ${evolution || '<div class="text-secondary small">No hay evolución anual disponible.</div>'}
                </div>
                <div class="analysis-overview-card">
                    <div class="apple-eyebrow text-warning mb-1"><i class="fa-solid fa-fire me-1"></i>PERIODOS MÁS INTENSOS</div>
                    <h5 class="text-white fw-bold mb-3">Tus picos de escucha</h5>
                    <div class="row g-2">
                        <div class="col-12 col-md-6"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size:0.68rem;">Día con más reproducciones</div><div class="text-warning fw-bold fs-5">${formatNumber(topDay?.count || 0)}</div><div class="text-secondary" style="font-size:0.68rem;">${topDayLabel}</div></div></div>
                        <div class="col-12 col-md-6"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size:0.68rem;">Mes con más reproducciones</div><div class="text-warning fw-bold fs-5">${formatNumber(topMonth?.plays || 0)}</div><div class="text-secondary" style="font-size:0.68rem;">${topMonthLabel}</div></div></div>
                    </div>
                </div>
            </div>
            <div>
                <div class="analysis-overview-card">
                    <div class="apple-eyebrow text-info mb-1"><i class="fa-solid fa-clock me-1"></i>HORARIOS Y DÍAS</div>
                    <h5 class="text-white fw-bold mb-3">Cuándo escuchas más música</h5>
                    <div class="row g-3">
                        <div class="col-12 col-md-6"><div class="text-secondary mb-2" style="font-size:0.68rem;">Horas del día</div>${hourlyBars || '<div class="text-secondary small">Sin datos.</div>'}</div>
                        <div class="col-12 col-md-6"><div class="text-secondary mb-2" style="font-size:0.68rem;">Días de la semana</div>${weekdayBars || '<div class="text-secondary small">Sin datos.</div>'}</div>
                    </div>
                </div>
            </div>
        </div>
    `;
}
window.renderAnalysisOverview = renderAnalysisOverview;

async function refreshHomeView() {
    try {
        // 1. Saludo según hora del día y usuario
        updateHomeGreetingOnly();

        // 2. Racha en home usando getStreakInfo
        const streakInfo = getStreakInfo();
        const streakCountEl = document.getElementById('home-streak-count');
        if (streakCountEl) streakCountEl.textContent = streakInfo.current;

        // 3. Métricas clave (Streams, Horas, Artistas)
        const db = await getActiveDatabase();
        if (db) {
            if (!engagementInitialized) {
                setTimeout(() => initEngagement(db), 60);
            }
            if (!currentHomeHookQuestion) {
                generateHomeHookGame(db);
            }

            // 4. Tu #1 y Mini-Top 5
            await renderHomeHighlights(db);
        }
    } catch (err) {
        console.error('Error al actualizar Home View:', err);
    }
}

async function renderHomeHighlights(db) {
    const spotlightEl = document.getElementById('home-spotlight-content');
    const miniListEl = document.getElementById('home-top-mini-list');
    if (!db) return;

    try {
        const now = new Date();
        const curY = String(now.getFullYear());
        const curM = String(now.getMonth() + 1);
        const curYM = `month-${curY}-${curM.padStart(2, '0')}`;
        const monthNamesEs = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
        const currentMonthName = monthNamesEs[now.getMonth()];

        // OJO: Solo canciones del mes EN CURSO para Bento 1 ("#1 EN ROTACIÓN")
        const baseTracks = (db.yearlyTops?.[curY]?.months?.[curM]?.tracks) || [];
        const tracksMap = new Map();
        baseTracks.forEach(t => {
            const artistName = t.artist ? (t.artist.name || t.artist['#text'] || t.artist) : '';
            const k = `${normalizeKey(t.name)}:::${normalizeKey(artistName)}`;
            tracksMap.set(k, {
                name: t.name,
                artist: artistName,
                album: t.album || '',
                plays: t.plays || 0,
                uri: t.uri || null
            });
        });

        // OJO: Artistas del mes EN CURSO para Bento 4 ("TOP 5 ARTISTAS EN ROTACIÓN")
        const baseArtists = (db.yearlyTops?.[curY]?.months?.[curM]?.artists) || [];
        const artistsMap = new Map();
        baseArtists.forEach(a => {
            const aName = a.name || a['#text'] || '';
            if (!aName) return;
            const k = normalizeKey(aName);
            artistsMap.set(k, {
                name: aName,
                plays: a.plays || a.playcount || 0
            });
        });

        // Sumar streams en vivo (Spotify/Supabase) que pertenezcan ESTRICTAMENTE a este mes actual y posteriores al corte
        const cutoffMs = Date.parse(window.TuneTrackerStats?.getDbCutoffIso?.(db) || db?.summary?.lastStream || '2026-10-16T00:39:28.526Z') || 0;
        if (Array.isArray(lastFmRecentDelta)) {
            lastFmRecentDelta.forEach(dt => {
                const tsMs = window.TuneTrackerStats?.extractTimestampMs?.(dt) || ((parseInt(dt?.date?.uts || dt?.uts, 10) || 0) * 1000);
                if (!tsMs || tsMs <= cutoffMs) return;
                const d = new Date(tsMs);
                if (String(d.getFullYear()) !== curY || String(d.getMonth() + 1) !== curM) return;

                const dtName = dt.name;
                const dtArtist = dt.artist ? (dt.artist['#text'] || dt.artist.name || '') : '';
                const dtAlbum = dt.album ? (dt.album['#text'] || dt.album.name || '') : '';

                if (dtName) {
                    const k = `${normalizeKey(dtName)}:::${normalizeKey(dtArtist)}`;
                    const existing = tracksMap.get(k);
                    if (existing) {
                        existing.plays += 1;
                    } else {
                        tracksMap.set(k, {
                            name: dtName,
                            artist: dtArtist,
                            album: dtAlbum,
                            plays: 1,
                            uri: null
                        });
                    }
                }

                if (dtArtist) {
                    const kArt = normalizeKey(dtArtist);
                    const existingArt = artistsMap.get(kArt);
                    if (existingArt) {
                        existingArt.plays += 1;
                    } else {
                        artistsMap.set(kArt, {
                            name: dtArtist,
                            plays: 1
                        });
                    }
                }
            });
        }

        const sorted = Array.from(tracksMap.values()).filter(t => t.plays > 0).sort((a, b) => b.plays - a.plays);
        const sortedArtists = Array.from(artistsMap.values()).filter(a => a.plays > 0).sort((a, b) => b.plays - a.plays);

        // 1. Destacado #1 del mes (Canción en rotación)
        if (spotlightEl) {
            if (sorted.length === 0) {
                spotlightEl.innerHTML = `
                    <div class="d-flex align-items-center gap-3 w-100 py-1">
                        <div class="rounded-circle d-flex align-items-center justify-content-center flex-shrink-0" style="width: 52px; height: 52px; background: rgba(168, 85, 247, 0.12); border: 1px dashed rgba(168, 85, 247, 0.35);">
                            <i class="fa-solid fa-compact-disc text-primary fs-5"></i>
                        </div>
                        <div class="overflow-hidden flex-grow-1">
                            <div class="fw-bold text-white text-truncate" style="font-size: 0.95rem;">Inicio de ${currentMonthName}</div>
                            <div class="text-secondary small" style="font-size: 0.74rem;">0 streams este mes. Escucha música para posicionar tu tema #1 en rotación.</div>
                        </div>
                    </div>
                `;
            } else {
                const top1 = sorted[0];
                const top1Key = `track::${normalizeKey(top1.name)}::${normalizeKey(top1.artist)}`;
                const top1Cover = artCache[top1Key] || FALLBACK_ART_SVG;

                spotlightEl.innerHTML = `
                    <div class="position-relative flex-shrink-0">
                        <img id="home-spotlight-img" src="${top1Cover}" class="rounded-4 shadow-lg border border-white border-opacity-15" style="width: 84px; height: 84px; object-fit: cover;" alt="Cover" onerror="safeImgError(this)">
                    </div>
                    <div class="overflow-hidden flex-grow-1" style="min-width: 0;">
                        <div class="fw-bold text-white text-truncate" style="font-size: 1.18rem; letter-spacing: -0.02em;" title="${escapeHtml(top1.name)}">${escapeHtml(top1.name)}</div>
                        <div class="text-secondary text-truncate mb-2" style="font-size: 0.85rem;">${escapeHtml(top1.artist)}</div>
                        <div class="d-flex align-items-center flex-wrap gap-2">
                            <span class="badge rounded-pill px-2.5 py-1" style="background: rgba(191,90,242,0.18); color: #e9d5ff; font-size: 0.72rem; border: 1px solid rgba(191,90,242,0.35);">
                                <i class="fa-solid fa-headphones me-1"></i>${formatNumber(top1.plays)} ${top1.plays === 1 ? 'stream' : 'streams'} (${currentMonthName})
                            </span>
                            <button type="button" class="btn btn-sm btn-outline-light rounded-pill px-2.5 py-0.5" style="font-size: 0.70rem; border-color: rgba(255,255,255,0.18);" onclick="showItemStats('track', '${escapeJsStr(top1.name)}', '${escapeJsStr(top1.artist)}')">
                                <i class="fa-solid fa-chart-simple me-1 text-info"></i>Detalles
                            </button>
                            ${isAppOwner() ? `
                            <button type="button" class="btn btn-sm btn-outline-info rounded-pill px-2.5 py-0.5" style="font-size: 0.70rem;" onclick="openStreamAdjustmentModal('track', '${escapeJsStr(top1.name)}', '${escapeJsStr(top1.artist)}')">
                                <i class="fa-solid fa-sliders me-1"></i>Ajustar
                            </button>` : ''}
                        </div>
                    </div>
                `;

                if (!artCache[top1Key]) {
                    resolveSpotifyArtwork(top1.name, top1.artist, 'track', 'home-spotlight-img');
                }
            }
        }

        // 2. Mini Top 5 Artistas en rotación del mes (Bento 4)
        if (miniListEl) {
            if (sortedArtists.length === 0) {
                miniListEl.innerHTML = `
                    <div class="text-center py-3 text-secondary" style="font-size: 0.74rem;">
                        <i class="fa-regular fa-clock me-1 text-muted"></i>Aún sin artistas en rotación para ${currentMonthName}. Se irá llenando a medida que avances en el mes.
                    </div>
                `;
            } else {
                const top5Artists = sortedArtists.slice(0, 5);
                miniListEl.innerHTML = top5Artists.map((a, idx) => {
                    const aKey = `artist::${normalizeKey(a.name)}::`;
                    const aCover = artCache[aKey] || FALLBACK_ART_SVG;
                    const imgElementId = `home-mini-artist-${idx}`;

                    return `
                        <div class="d-flex align-items-center justify-content-between p-2 rounded-2" style="background: rgba(255, 255, 255, 0.02); border: 1px solid rgba(255, 255, 255, 0.05); cursor: pointer;" onclick="showItemStats('artist', '${escapeJsStr(a.name)}', '')">
                            <div class="d-flex align-items-center gap-2.5 overflow-hidden" style="min-width: 0;">
                                <span class="fw-bold text-secondary text-center flex-shrink-0" style="width: 18px; font-size: 0.78rem;">#${idx + 1}</span>
                                <img id="${imgElementId}" src="${aCover}" class="rounded-circle flex-shrink-0" style="width: 36px; height: 36px; object-fit: cover; border: 1px solid rgba(255, 255, 255, 0.1);" alt="${escapeHtml(a.name)}" onerror="safeImgError(this)">
                                <div class="overflow-hidden" style="min-width: 0;">
                                    <div class="fw-semibold text-white text-truncate" style="font-size: 0.82rem;">${escapeHtml(a.name)}</div>
                                    <div class="text-secondary text-truncate" style="font-size: 0.70rem;">Artista en rotación</div>
                                </div>
                            </div>
                            <span class="badge bg-secondary bg-opacity-25 text-white flex-shrink-0 ms-2" style="font-size: 0.68rem;">${formatNumber(a.plays)} ${a.plays === 1 ? 'play' : 'plays'}</span>
                        </div>
                    `;
                }).join('');

                // Resolver fotos de los artistas de forma asíncrona
                top5Artists.forEach((a, idx) => {
                    const aKey = `artist::${normalizeKey(a.name)}::`;
                    const imgElementId = `home-mini-artist-${idx}`;
                    if (!artCache[aKey]) {
                        resolveSpotifyArtwork(a.name, '', 'artist', imgElementId);
                    }
                });
            }
        }

        // 3. Mini Top 5 Canciones en rotación del mes (Bento 4)
        const tracksMiniListEl = document.getElementById('home-top-tracks-mini-list');
        if (tracksMiniListEl) {
            if (sorted.length === 0) {
                tracksMiniListEl.innerHTML = `
                    <div class="text-center py-3 text-secondary" style="font-size: 0.74rem;">
                        <i class="fa-regular fa-clock me-1 text-muted"></i>Aún sin canciones en rotación para ${currentMonthName}. Se irá llenando a medida que avances en el mes.
                    </div>
                `;
            } else {
                const top5Tracks = sorted.slice(0, 5);
                tracksMiniListEl.innerHTML = top5Tracks.map((t, idx) => {
                    const tKey = `track::${normalizeKey(t.name)}::${normalizeKey(t.artist)}`;
                    const tCover = artCache[tKey] || FALLBACK_ART_SVG;
                    const imgElementId = `home-mini-track-${idx}`;

                    return `
                        <div class="d-flex align-items-center justify-content-between p-2 rounded-2" style="background: rgba(255, 255, 255, 0.02); border: 1px solid rgba(255, 255, 255, 0.05); cursor: pointer;" onclick="showItemStats('track', '${escapeJsStr(t.name)}', '${escapeJsStr(t.artist)}')">
                            <div class="d-flex align-items-center gap-2.5 overflow-hidden" style="min-width: 0;">
                                <span class="fw-bold text-secondary text-center flex-shrink-0" style="width: 18px; font-size: 0.78rem;">#${idx + 1}</span>
                                <img id="${imgElementId}" src="${tCover}" class="rounded-2 flex-shrink-0" style="width: 36px; height: 36px; object-fit: cover; border: 1px solid rgba(255, 255, 255, 0.1);" alt="${escapeHtml(t.name)}" onerror="safeImgError(this)">
                                <div class="overflow-hidden" style="min-width: 0;">
                                    <div class="fw-semibold text-white text-truncate" style="font-size: 0.82rem;" title="${escapeHtml(t.name)}">${escapeHtml(t.name)}</div>
                                    <div class="text-secondary text-truncate" style="font-size: 0.70rem;" title="${escapeHtml(t.artist)}">${escapeHtml(t.artist)}</div>
                                </div>
                            </div>
                            <span class="badge bg-secondary bg-opacity-25 text-white flex-shrink-0 ms-2" style="font-size: 0.68rem;">${formatNumber(t.plays)} ${t.plays === 1 ? 'stream' : 'streams'}</span>
                        </div>
                    `;
                }).join('');

                // Resolver fotos de los tracks de forma asíncrona
                top5Tracks.forEach((t, idx) => {
                    const tKey = `track::${normalizeKey(t.name)}::${normalizeKey(t.artist)}`;
                    const imgElementId = `home-mini-track-${idx}`;
                    if (!artCache[tKey]) {
                        resolveSpotifyArtwork(t.name, t.artist, 'track', imgElementId);
                    }
                });
            }
        }
    } catch (err) {
        console.error('Error renderizando highlights del home:', err);
    }
}

async function renderProfileSection() {
    applyUserProfileIdentityToUI();
    const container = document.getElementById('profile-section-content');
    if (!container) return;
    renderWeeklyWrapped();
    const [db] = await Promise.all([
        getActiveDatabase(),
        isAppOwner() ? loadTidalEstimates().catch(() => null) : Promise.resolve(null)
    ]);
    if (!isDemoMode()) {
        fetchLastFmDelta().then(() => {
            renderWeeklyWrapped();
            if (db) {
                renderMonthlyWrapped(db);
                renderProfileTimeline(db);
                updateProfileHeroStats(lastEngagementInfo, db);
            }
        });
    }
    updateProfileHeroStats(lastEngagementInfo, db);
    if (db) {
        renderMonthlyWrapped(db);
        renderProfileRecords();
        renderProfileTimeline(db);
    }
    if (lastEngagementInfo) {
        renderProgressModal(lastEngagementInfo);
        refreshEngagement();
    } else {
        container.innerHTML = '<div class="text-center py-4 text-secondary"><span class="spinner-border spinner-border-sm me-2 text-primary"></span>Cargando perfil y progreso...</div>';
        if (db) await initEngagement(db);
        await refreshEngagement();
    }
}

const WEEKLY_RECORD_KEY = 'tunetracker_weekly_record_v1';

function getWeeklyWrappedWindow(date = new Date()) {
    const end = new Date(date);
    end.setHours(23, 59, 59, 999);
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    start.setHours(0, 0, 0, 0);
    return { start, end };
}

function getWeeklyWrappedEntries(date = new Date()) {
    const { start, end } = getWeeklyWrappedWindow(date);
    return (lastFmRecentDelta || []).filter(track => {
        const uts = parseInt(track?.date?.uts || track?.uts, 10);
        if (!uts) return false;
        const playedAt = new Date(uts * 1000);
        return playedAt >= start && playedAt <= end;
    });
}

function getWeeklyWrappedRecord() {
    try {
        return JSON.parse(localStorage.getItem(WEEKLY_RECORD_KEY) || '{}');
    } catch (e) {
        return {};
    }
}

function saveWeeklyWrappedRecord(record) {
    try {
        localStorage.setItem(WEEKLY_RECORD_KEY, JSON.stringify(record));
    } catch (e) {}
}

function renderWeeklyWrapped() {
    const box = document.getElementById('weekly-wrapped');
    if (!box) return;

    const isDemo = isDemoMode();
    const now = new Date();
    const { start, end } = getWeeklyWrappedWindow(now);
    let entries = getWeeklyWrappedEntries(now);

    if (isDemo) {
        const demo = buildDemoDatabase();
        entries = (demo.recent || []).map((track, index) => ({
            name: track.name,
            artist: { '#text': track.artist },
            album: { '#text': track.album },
            date: { uts: Math.floor((now.getTime() - index * 8 * 60 * 60 * 1000) / 1000) }
        }));
    }

    const trackMap = new Map();
    const artistMap = new Map();
    const albumMap = new Map();
    entries.forEach(track => {
        const name = entryName(track);
        const artist = entryArtist(track);
        const album = track.album ? entryName(track.album) : '';
        if (!name || !artist) return;
        const trackKey = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        const artistKey = normalizeKey(artist);
        const albumKey = `${normalizeKey(album)}:::${artistKey}`;
        const currentTrack = trackMap.get(trackKey) || { name, artist, plays: 0, coverKey: `track::${normalizeKey(name)}::${normalizeKey(artist)}` };
        currentTrack.plays++;
        trackMap.set(trackKey, currentTrack);
        artistMap.set(artistKey, { name: artist, plays: (artistMap.get(artistKey)?.plays || 0) + 1 });
        if (album) albumMap.set(albumKey, { name: album, artist, plays: (albumMap.get(albumKey)?.plays || 0) + 1 });
    });

    const tracks = [...trackMap.values()].sort((a, b) => b.plays - a.plays);
    const artists = [...artistMap.values()].sort((a, b) => b.plays - a.plays);
    const albums = [...albumMap.values()].sort((a, b) => b.plays - a.plays);
    const streams = entries.length;
    const hours = streams * 3.5 / 60;
    const record = getWeeklyWrappedRecord();
    const previousRecord = Number(record.streams) || 0;
    const isRecord = streams > previousRecord;
    if (streams > previousRecord) {
        saveWeeklyWrappedRecord({ streams, week: start.toISOString().slice(0, 10) });
    }

    const formatDay = value => value.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
    const periodLabel = `${formatDay(start)} — ${formatDay(end)}`;
    const topTrack = tracks[0];
    const cover = topTrack ? (artCache[topTrack.coverKey] || FALLBACK_ART_SVG) : '/logo.png';
    const recordLabel = isRecord && streams > 0
        ? '¡Nuevo récord semanal!'
        : `${formatNumber(previousRecord)} streams es tu récord`;

    if (!streams) {
        box.innerHTML = `
            <div class="weekly-wrapped-card p-3 p-md-4">
                <div class="apple-eyebrow text-info mb-2"><i class="fa-solid fa-sparkles"></i> WRAPPED SEMANAL</div>
                <h4 class="text-white fw-bold mb-1">Tu semana todavía está empezando</h4>
                <p class="text-secondary small mb-0">Conecta Last.fm y vuelve después de escuchar música para ver tu resumen.</p>
            </div>
        `;
        return;
    }

    const renderRank = (items, icon, suffix = 'streams') => items.slice(0, 3).map((item, index) => `
        <div class="weekly-wrapped-rank">
            <span class="text-secondary fw-bold" style="width: 18px;">${index + 1}</span>
            <span class="flex-grow-1 text-white text-truncate" style="font-size: 0.8rem;">${escapeHtml(item.name)}</span>
            <span class="text-secondary text-nowrap" style="font-size: 0.7rem;">${formatNumber(item.plays)} ${suffix}</span>
        </div>
    `).join('');

    box.innerHTML = `
        <div class="weekly-wrapped-card p-3 p-md-4">
            <div class="position-relative" style="z-index: 1;">
                <div class="d-flex align-items-start justify-content-between gap-3 mb-4">
                    <div>
                        <div class="apple-eyebrow text-info mb-2"><i class="fa-solid fa-sparkles"></i> WRAPPED SEMANAL</div>
                        <h3 class="text-white fw-bold mb-1" style="letter-spacing: -0.04em;">Tu semana en música</h3>
                        <div class="text-secondary" style="font-size: 0.76rem;">${periodLabel}</div>
                    </div>
                    <span class="badge rounded-pill px-2.5 py-1" style="background: rgba(56,189,248,0.12); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.25); font-size: 0.66rem;">7 DÍAS</span>
                </div>

                <div class="d-flex align-items-center gap-3 mb-4">
                    <img class="weekly-wrapped-cover" src="${cover}" alt="Portada de ${escapeHtml(topTrack?.name || 'tu semana')}" onerror="safeImgError(this)">
                    <div class="min-w-0">
                        <div class="text-secondary text-uppercase fw-bold mb-1" style="font-size: 0.62rem; letter-spacing: 0.08em;">Tu canción #1</div>
                        <div class="text-white fw-bold text-truncate" style="font-size: 1.15rem;">${escapeHtml(topTrack.name)}</div>
                        <div class="text-secondary text-truncate" style="font-size: 0.82rem;">${escapeHtml(topTrack.artist)}</div>
                        <div class="mt-2 text-info fw-semibold" style="font-size: 0.75rem;">${formatNumber(topTrack.plays)} reproducciones</div>
                    </div>
                </div>

                <div class="row g-2 mb-4">
                    <div class="col-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Streams</div><div class="text-white fw-bold fs-5 mt-1">${formatNumber(streams)}</div></div></div>
                    <div class="col-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Tiempo</div><div class="text-white fw-bold fs-5 mt-1">${hours.toFixed(1)}h</div></div></div>
                    <div class="col-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Artistas</div><div class="text-white fw-bold fs-5 mt-1">${artists.length}</div></div></div>
                </div>

                <div class="row g-3">
                    <div class="col-12 col-md-6">
                        <div class="text-secondary text-uppercase fw-bold mb-2" style="font-size: 0.63rem; letter-spacing: 0.08em;"><i class="fa-solid fa-microphone-lines text-primary me-1"></i>Artistas favoritos</div>
                        ${renderRank(artists, 'fa-microphone-lines')}
                    </div>
                    <div class="col-12 col-md-6">
                        <div class="text-secondary text-uppercase fw-bold mb-2" style="font-size: 0.63rem; letter-spacing: 0.08em;"><i class="fa-solid fa-compact-disc text-warning me-1"></i>Álbumes en rotación</div>
                        ${renderRank(albums, 'fa-compact-disc')}
                    </div>
                </div>

                <div class="d-flex align-items-center justify-content-between gap-2 mt-4 pt-3 border-top border-light border-opacity-10">
                    <div class="${isRecord ? 'text-warning' : 'text-secondary'} fw-semibold" style="font-size: 0.75rem;"><i class="fa-solid fa-trophy me-1"></i>${recordLabel}</div>
                    <div class="text-secondary text-end" style="font-size: 0.68rem;">Récord personal semanal<br><strong class="text-white">${formatNumber(Math.max(streams, previousRecord))} streams</strong></div>
                </div>
            </div>
        </div>
    `;

    if (topTrack && !artCache[topTrack.coverKey]) {
        resolveSpotifyArtwork(topTrack.name, topTrack.artist, 'track', null);
    }
}
window.renderWeeklyWrapped = renderWeeklyWrapped;

function getMonthWrappedData(db) {
    const now = new Date();
    const completedMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const year = String(completedMonth.getFullYear());
    const month = String(completedMonth.getMonth() + 1);
    const monthData = db?.yearlyTops?.[year]?.months?.[month] || {};
    const tracks = (monthData.tracks || []).map(track => ({ ...track }));
    const trackMap = new Map(tracks.map(track => [
        `${normalizeKey(track.name)}:::${normalizeKey(track.artist)}`,
        track
    ]));
    const artistMap = new Map((monthData.artists || []).map(artist => [
        normalizeKey(artist.name),
        { ...artist }
    ]));
    const albumMap = new Map((monthData.albums || []).map(album => [
        `${normalizeKey(album.name)}:::${normalizeKey(album.artist)}`,
        { ...album }
    ]));

    (lastFmRecentDelta || []).forEach(track => {
        const uts = parseInt(track?.date?.uts, 10);
        if (!uts) return;
        const playedAt = new Date(uts * 1000);
        if (playedAt.getFullYear() !== Number(year) || playedAt.getMonth() + 1 !== Number(month)) return;
        const name = entryName(track);
        const artist = entryArtist(track);
        const album = entryName(track.album);
        if (!name || !artist) return;
        const trackKey = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        const artistKey = normalizeKey(artist);
        const albumKey = `${normalizeKey(album)}:::${artistKey}`;
        const currentTrack = trackMap.get(trackKey) || { name, artist, album, plays: 0 };
        currentTrack.plays = (currentTrack.plays || 0) + 1;
        trackMap.set(trackKey, currentTrack);
        const currentArtist = artistMap.get(artistKey) || { name: artist, plays: 0 };
        currentArtist.plays = (currentArtist.plays || 0) + 1;
        artistMap.set(artistKey, currentArtist);
        if (album) {
            const currentAlbum = albumMap.get(albumKey) || { name: album, artist, plays: 0 };
            currentAlbum.plays = (currentAlbum.plays || 0) + 1;
            albumMap.set(albumKey, currentAlbum);
        }
    });

    const sortedTracks = [...trackMap.values()].filter(item => item.plays > 0).sort((a, b) => b.plays - a.plays);
    const sortedArtists = [...artistMap.values()].filter(item => item.plays > 0).sort((a, b) => b.plays - a.plays);
    const sortedAlbums = [...albumMap.values()].filter(item => item.plays > 0).sort((a, b) => b.plays - a.plays);
    const plays = sortedTracks.reduce((sum, item) => sum + (item.plays || 0), 0);
    return {
        monthName: MESES_ES[completedMonth.getMonth()],
        plays: monthData.plays || plays,
        hours: monthData.hours || (plays * 3.5 / 60),
        tracks: sortedTracks,
        artists: sortedArtists,
        albums: sortedAlbums
    };
}

function renderMonthlyWrapped(db) {
    const box = document.getElementById('monthly-wrapped');
    if (!box) return;
    const data = getMonthWrappedData(db);
    const topTrack = data.tracks[0];
    const topArtist = data.artists[0];
    if (!topTrack || !data.plays) {
        box.innerHTML = '';
        return;
    }
    const coverKey = `track::${normalizeKey(topTrack.name)}::${normalizeKey(topTrack.artist)}`;
    const cover = artCache[coverKey] || FALLBACK_ART_SVG;
    const topList = data.tracks.slice(0, 5).map((track, index) => `
        <div class="profile-suggestion">
            <span class="text-secondary fw-bold" style="width: 18px;">${index + 1}</span>
            <span class="flex-grow-1 text-white text-truncate" style="font-size: 0.78rem;">${escapeHtml(track.name)}</span>
            <span class="text-secondary" style="font-size: 0.68rem;">${formatNumber(track.plays)}</span>
        </div>
    `).join('');
    box.innerHTML = `
        <div class="profile-feature-card" style="background: radial-gradient(circle at 90% 0%, rgba(245,158,11,0.18), transparent 35%), linear-gradient(145deg, #211b13, #111217 72%); border-color: rgba(245,158,11,0.28);">
            <div class="d-flex align-items-start justify-content-between gap-3 mb-3">
                <div>
                    <div class="feature-label text-warning mb-1"><i class="fa-solid fa-calendar-star me-1"></i>WRAPPED MENSUAL</div>
                    <h4 class="text-white fw-bold mb-1">Tu ${data.monthName} musical</h4>
                    <div class="text-secondary" style="font-size: 0.74rem;">Una lectura rápida de tu mes</div>
                </div>
                <div class="text-end"><div class="text-white fw-bold fs-5">${formatNumber(data.plays)}</div><div class="text-secondary" style="font-size: 0.65rem;">streams</div></div>
            </div>
            <div class="row g-3 align-items-center">
                <div class="col-12 col-md-5">
                    <div class="d-flex align-items-center gap-3">
                        <img src="${cover}" class="weekly-wrapped-cover" alt="Portada de ${escapeHtml(topTrack.name)}" onerror="safeImgError(this)">
                        <div class="min-w-0">
                            <div class="text-secondary" style="font-size: 0.66rem;">CANCIÓN DEL MES</div>
                            <div class="text-white fw-bold text-truncate">${escapeHtml(topTrack.name)}</div>
                            <div class="text-secondary text-truncate" style="font-size: 0.76rem;">${escapeHtml(topTrack.artist)}</div>
                            <div class="text-warning mt-1" style="font-size: 0.7rem;">${formatNumber(topTrack.plays)} reproducciones</div>
                        </div>
                    </div>
                    <div class="d-flex gap-2 mt-3">
                        <span class="badge rounded-pill bg-light bg-opacity-10 text-white">${Number(data.hours).toFixed(1)} h escuchadas</span>
                        <span class="badge rounded-pill bg-light bg-opacity-10 text-white">${escapeHtml(topArtist?.name || '—')} fue tu #1</span>
                    </div>
                </div>
                <div class="col-12 col-md-7">${topList}</div>
            </div>
        </div>
    `;
    if (!artCache[coverKey]) resolveSpotifyArtwork(topTrack.name, topTrack.artist, 'track', null);
}

async function renderProfileRecords() {
    const box = document.getElementById('profile-records');
    const challengeSlot = document.getElementById('profile-challenge-slot');
    if (!box) return;
    const insights = await loadInsightsData();
    const records = insights?.records;
    if (!records?.topDay) {
        box.innerHTML = '';
        box.classList.add('d-none');
        if (challengeSlot) {
            challengeSlot.classList.remove('col-lg-6');
            challengeSlot.classList.add('col-lg-12');
        }
        return;
    }
    box.classList.remove('d-none');
    if (challengeSlot) {
        challengeSlot.classList.remove('col-lg-12');
        challengeSlot.classList.add('col-lg-6');
    }
    const date = new Date(`${records.topDay.date}T12:00:00Z`).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
    box.innerHTML = `
        <div class="profile-feature-card" style="background: radial-gradient(circle at 90% 0%, rgba(234,179,8,0.16), transparent 34%), linear-gradient(145deg, #1d1a13, #111217 72%); border-color: rgba(234,179,8,0.25);">
            <div class="d-flex align-items-center justify-content-between gap-3 mb-3">
                <div><div class="feature-label text-warning mb-1"><i class="fa-solid fa-trophy me-1"></i>RÉCORDS</div><h5 class="text-white fw-bold mb-0">Tus marcas personales</h5></div>
                <button class="btn btn-sm btn-outline-warning rounded-pill px-3" style="font-size: 0.7rem;" onclick="openRecordsModal()">Ver historial</button>
            </div>
            <div class="row g-2">
                <div class="col-12 col-md-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Día más intenso</div><div class="text-warning fw-bold fs-5">${formatNumber(records.topDay.count)}</div><div class="text-secondary" style="font-size: 0.68rem;">${date}</div></div></div>
                <div class="col-6 col-md-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Días activos</div><div class="text-white fw-bold fs-5">${formatNumber(records.totalDaysActive)}</div><div class="text-secondary" style="font-size: 0.68rem;">en tu historial</div></div></div>
                <div class="col-6 col-md-4"><div class="weekly-wrapped-stat"><div class="text-secondary" style="font-size: 0.68rem;">Promedio diario</div><div class="text-white fw-bold fs-5">${records.avgPlaysPerDay}</div><div class="text-secondary" style="font-size: 0.68rem;">streams por día</div></div></div>
            </div>
        </div>
    `;
}

function getUnifiedYearOverview(db, year) {
    const yearStr = String(year);
    const baseYearData = db?.yearlyTops?.[yearStr] || null;
    if (window.TuneTrackerStats && db) {
        const computed = window.TuneTrackerStats.computeRangeStats({
            db,
            liveTracks: lastFmRecentDelta,
            source: 'unified',
            range: `year-${yearStr}`,
            tidalEstimates: typeof tidalEstimates !== 'undefined' ? tidalEstimates : null,
            overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
            isOwner: typeof isAppOwner === 'function' ? isAppOwner() : false
        });
        if (computed && (computed.plays > 0 || computed.artists?.length || computed.tracks?.length)) {
            return {
                year: yearStr,
                plays: computed.plays || 0,
                artists: computed.artists || [],
                tracks: computed.tracks || []
            };
        }
    }
    return {
        year: yearStr,
        plays: baseYearData?.plays || 0,
        artists: baseYearData?.artists || [],
        tracks: baseYearData?.tracks || []
    };
}

function renderProfileTimeline(db) {
    const box = document.getElementById('profile-timeline');
    if (!box) return;
    const years = Object.keys(db?.yearlyTops || {}).filter(year => /^\d{4}$/.test(year)).sort((a, b) => Number(b) - Number(a));
    const items = years.map(year => {
        const yearData = getUnifiedYearOverview(db, year);
        const artist = yearData?.artists?.[0];
        const track = yearData?.tracks?.[0];
        if (!artist && !track) return '';
        return `
            <div class="profile-timeline-item">
                <div class="text-info fw-bold" style="font-size: 0.72rem;">${year}</div>
                <div class="text-white fw-semibold mt-1" style="font-size: 0.82rem;">${escapeHtml(artist?.name || 'Etapa exploratoria')}</div>
                <div class="text-secondary" style="font-size: 0.72rem;">${track ? `Tu canción más repetida: <strong class="text-white">${escapeHtml(track.name)}</strong>` : 'Tu historia musical de ese año'}</div>
                <div class="text-secondary mt-1" style="font-size: 0.68rem;">${formatNumber(yearData.plays || 0)} reproducciones · <button class="btn btn-link p-0 text-info text-decoration-none" style="font-size: 0.68rem;" onclick="openCapsuleModal()">Explorar la cápsula</button></div>
            </div>
        `;
    }).filter(Boolean).slice(0, 8).join('');
    box.innerHTML = `
        <div class="profile-feature-card">
            <div class="feature-label text-primary mb-1"><i class="fa-solid fa-timeline me-1"></i>TIMELINE MUSICAL</div>
            <div class="d-flex align-items-center justify-content-between mb-3"><h5 class="text-white fw-bold mb-0">Tus eras musicales</h5><span class="text-secondary" style="font-size: 0.68rem;">${years.length} años registrados</span></div>
            <div>${items || '<div class="text-secondary small">Aún no hay suficientes años para construir tu timeline.</div>'}</div>
        </div>
    `;
}

// Exponer funciones interactivas globalmente
window.openProfileSection = openProfileSection;
window.rerollDailyChallenge = rerollDailyChallenge;
window.selectCapsuleYear = selectCapsuleYear;
window.handleTriviaAnswer = handleTriviaAnswer;
window.advanceTriviaQuestion = advanceTriviaQuestion;
window.toggleErasRacePlay = toggleErasRacePlay;
window.scrubErasRace = scrubErasRace;
window.resetErasRace = resetErasRace;
window.showArtistMilestoneCelebration = showArtistMilestoneCelebration;

// Inicializar estado de Supabase en UI al arrancar
updateCloudUI('active');

window.openGoogleDriveModal = openGoogleDriveModal;
window.saveToCloudDatabase = saveToCloudDatabase;
window.loadFromCloudDatabase = loadFromCloudDatabase;
window.saveToGoogleDrive = saveToCloudDatabase;
window.loadFromGoogleDrive = loadFromCloudDatabase;
window.triggerGoogleDriveAutoSync = triggerGoogleDriveAutoSync;
window.promptAndSaveCuratorToCloud = promptAndSaveCuratorToCloud;



// ====================================================
// MEJORA 5 & 6: COMPARADOR DE PERIODOS Y EXPORTACIÓN
// ====================================================

function getPeriodStatsHelper(db, periodKey) {
    const label = typeof getRangeLabel === 'function' ? getRangeLabel(periodKey) : periodKey;
    if (!db && !Array.isArray(lastFmRecentDelta)) return { plays: 0, hours: 0, artists: [], label };
    if (window.TuneTrackerStats) {
        const res = window.TuneTrackerStats.computeRangeStats({
            db,
            liveTracks: lastFmRecentDelta,
            source: currentSource,
            range: periodKey,
            tidalEstimates: typeof tidalEstimates !== 'undefined' ? tidalEstimates : null,
            overrideDeltaFn: typeof getCustomOverrideDeltaPlays === 'function' ? getCustomOverrideDeltaPlays : null,
            isOwner: typeof isAppOwner === 'function' ? isAppOwner() : false
        });
        return {
            plays: res.plays || 0,
            hours: res.hours || 0,
            artists: res.artists || [],
            label
        };
    }
    return { plays: 0, hours: 0, artists: [], label };
}

async function openPeriodComparisonModal() {
    const modalEl = document.getElementById('comparePeriodsModal');
    if (!modalEl) return;
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();

    const selectA = document.getElementById('compare-period-a');
    const selectB = document.getElementById('compare-period-b');
    const [db] = await Promise.all([
        getActiveDatabase(),
        typeof fetchLastFmDelta === 'function' ? fetchLastFmDelta() : Promise.resolve()
    ]);

    if (db && db.yearlyTops && selectA && selectB) {
        const prevValA = selectA.value;
        const prevValB = selectB.value;
        const years = window.TuneTrackerStats
            ? window.TuneTrackerStats.getAvailableYears(db, lastFmRecentDelta)
            : Object.keys(db.yearlyTops).filter(y => /^\d{4}$/.test(y)).sort((a, b) => b.localeCompare(a));

        const cutoffMs = Date.parse(window.TuneTrackerStats?.getDbCutoffIso?.(db) || '2026-10-16T00:39:28.526Z') || 0;
        const liveMonthsSet = new Set();
        (lastFmRecentDelta || []).forEach(t => {
            const ms = window.TuneTrackerStats?.extractTimestampMs?.(t) || ((parseInt(t?.date?.uts || t?.uts, 10) || 0) * 1000);
            if (ms > cutoffMs) {
                const d = new Date(ms);
                liveMonthsSet.add(`${d.getFullYear()}-${d.getMonth() + 1}`);
            }
        });

        const monthOpts = [];
        const yearOpts = [];

        years.forEach(y => {
            yearOpts.push(`<option value="year-${y}">Año ${y} completo</option>`);
            const mObj = db.yearlyTops[y]?.months || {};
            for (let m = 12; m >= 1; m--) {
                const hasStatic = (mObj[String(m)]?.plays || 0) > 0;
                const hasLive = liveMonthsSet.has(`${y}-${m}`);
                if (hasStatic || hasLive) {
                    monthOpts.push(`<option value="month-${y}-${m}">${MONTH_NAMES[m - 1]} ${y}</option>`);
                }
            }
        });

        const optionsHtml = `
            <optgroup label="📅 Años Completos">
                ${yearOpts.join('')}
            </optgroup>
            <optgroup label="🗓️ Meses Registrados">
                ${monthOpts.join('')}
            </optgroup>
        `;
        selectA.innerHTML = optionsHtml;
        selectB.innerHTML = optionsHtml;
        if (prevValA && Array.from(selectA.options).some(o => o.value === prevValA)) selectA.value = prevValA;
        else if (selectA.options.length > 0) selectA.selectedIndex = 0;
        if (prevValB && Array.from(selectB.options).some(o => o.value === prevValB)) selectB.value = prevValB;
        else if (selectB.options.length > 1) selectB.selectedIndex = 1;
    }

    if (selectA && !selectA.dataset.bound) {
        selectA.dataset.bound = 'true';
        selectA.addEventListener('change', runPeriodComparison);
    }
    if (selectB && !selectB.dataset.bound) {
        selectB.dataset.bound = 'true';
        selectB.addEventListener('change', runPeriodComparison);
    }

    await runPeriodComparison();
}
window.openPeriodComparisonModal = openPeriodComparisonModal;

async function runPeriodComparison() {
    const container = document.getElementById('compare-results-container');
    if (!container) return;

    const selectA = document.getElementById('compare-period-a');
    const selectB = document.getElementById('compare-period-b');
    const valA = selectA?.value || `year-${new Date().getFullYear()}`;
    const valB = selectB?.value || 'month-2026-10';

    const db = await getActiveDatabase();
    if (!db) {
        container.innerHTML = '<div class="text-center py-4 text-danger">No se pudo cargar la base de datos para comparar.</div>';
        return;
    }

    const dataA = getPeriodStatsHelper(db, valA);
    const dataB = getPeriodStatsHelper(db, valB);

    // Cálculos de variación %
    const playsDiff = dataA.plays - dataB.plays;
    const playsPct = dataB.plays > 0 ? ((playsDiff / dataB.plays) * 100).toFixed(1) : (dataA.plays > 0 ? '+100' : '0');
    const playsPctSign = playsDiff >= 0 ? '+' : '';

    const hoursDiff = dataA.hours - dataB.hours;
    const hoursPct = dataB.hours > 0 ? ((hoursDiff / dataB.hours) * 100).toFixed(1) : (dataA.hours > 0 ? '+100' : '0');
    const hoursPctSign = hoursDiff >= 0 ? '+' : '';

    // Mapeo de ranking de artistas
    const mapRankA = new Map();
    dataA.artists.forEach((art, idx) => {
        const name = art.name || art.artist || '';
        if (name) mapRankA.set(name.toLowerCase(), { rank: idx + 1, plays: art.plays || 0, origName: name });
    });

    const mapRankB = new Map();
    dataB.artists.forEach((art, idx) => {
        const name = art.name || art.artist || '';
        if (name) mapRankB.set(name.toLowerCase(), { rank: idx + 1, plays: art.plays || 0, origName: name });
    });

    // Encontrar artistas que subieron, bajaron o son nuevos
    const movers = [];
    mapRankA.forEach((infoA, key) => {
        const infoB = mapRankB.get(key);
        if (infoB) {
            const rankDelta = infoB.rank - infoA.rank; // positivo = subió posiciones
            movers.push({
                name: infoA.origName,
                rankA: infoA.rank,
                rankB: infoB.rank,
                rankDelta,
                playsA: infoA.plays,
                playsB: infoB.plays,
                type: rankDelta > 0 ? 'up' : (rankDelta < 0 ? 'down' : 'same')
            });
        } else {
            movers.push({
                name: infoA.origName,
                rankA: infoA.rank,
                rankB: null,
                rankDelta: 999,
                playsA: infoA.plays,
                playsB: 0,
                type: 'new'
            });
        }
    });

    const artistsUp = movers.filter(m => m.type === 'up' || m.type === 'new').sort((a, b) => b.rankDelta - a.rankDelta).slice(0, 6);
    const artistsDown = movers.filter(m => m.type === 'down').sort((a, b) => a.rankDelta - b.rankDelta).slice(0, 6);

    const playsClass = playsDiff >= 0 ? 'text-success' : 'text-danger';
    const playsBadgeBg = playsDiff >= 0 ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)';
    const playsBadgeColor = playsDiff >= 0 ? '#4ade80' : '#f87171';

    const hoursClass = hoursDiff >= 0 ? 'text-success' : 'text-danger';
    const hoursBadgeBg = hoursDiff >= 0 ? 'rgba(34,197,94,0.15)' : 'rgba(239,68,68,0.15)';
    const hoursBadgeColor = hoursDiff >= 0 ? '#4ade80' : '#f87171';

    container.innerHTML = `
        <!-- Tarjetas de Variación Global -->
        <div class="row g-2 mb-3">
            <div class="col-6">
                <div class="home-card p-3 text-center">
                    <span class="text-secondary" style="font-size: 0.70rem; text-transform: uppercase; font-weight: 700;">Streams Reproducidos</span>
                    <div class="d-flex align-items-baseline justify-content-center gap-1.5 mt-1">
                        <span class="fw-bold text-white fs-5">${dataA.plays.toLocaleString()}</span>
                        <span class="text-secondary small">vs ${dataB.plays.toLocaleString()}</span>
                    </div>
                    <div class="mt-2">
                        <span class="badge rounded-pill px-2 py-1" style="background: ${playsBadgeBg}; color: ${playsBadgeColor}; font-size: 0.74rem;">
                            <i class="fa-solid ${playsDiff >= 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'} me-1"></i>
                            ${playsPctSign}${playsPct}% (${playsDiff >= 0 ? '+' : ''}${playsDiff.toLocaleString()})
                        </span>
                    </div>
                </div>
            </div>
            <div class="col-6">
                <div class="home-card p-3 text-center">
                    <span class="text-secondary" style="font-size: 0.70rem; text-transform: uppercase; font-weight: 700;">Horas Escuchadas</span>
                    <div class="d-flex align-items-baseline justify-content-center gap-1.5 mt-1">
                        <span class="fw-bold text-white fs-5">${Math.round(dataA.hours).toLocaleString()} h</span>
                        <span class="text-secondary small">vs ${Math.round(dataB.hours).toLocaleString()} h</span>
                    </div>
                    <div class="mt-2">
                        <span class="badge rounded-pill px-2 py-1" style="background: ${hoursBadgeBg}; color: ${hoursBadgeColor}; font-size: 0.74rem;">
                            <i class="fa-solid ${hoursDiff >= 0 ? 'fa-arrow-trend-up' : 'fa-arrow-trend-down'} me-1"></i>
                            ${hoursPctSign}${hoursPct}% (${hoursDiff >= 0 ? '+' : ''}${hoursDiff.toFixed(1)} h)
                        </span>
                    </div>
                </div>
            </div>
        </div>

        <!-- Mapeo de Movimientos de Artistas -->
        <div class="row g-2">
            <!-- Artistas en Alza / Nuevos -->
            <div class="col-12 col-md-6">
                <div class="home-card p-2.5 h-100">
                    <div class="d-flex align-items-center justify-content-between mb-2 pb-1 border-bottom border-secondary border-opacity-10">
                        <span class="fw-bold text-success" style="font-size: 0.78rem;">
                            <i class="fa-solid fa-arrow-trend-up me-1"></i> Subieron o Entraron al Top
                        </span>
                        <span class="badge bg-success bg-opacity-25 text-success" style="font-size: 0.65rem;">Top Alzas</span>
                    </div>
                    <div class="d-flex flex-column gap-1.5">
                        ${artistsUp.length === 0 ? '<div class="text-secondary small text-center py-2">Sin cambios notables</div>' : ''}
                        ${artistsUp.map(art => `
                            <div class="d-flex align-items-center justify-content-between p-1.5 rounded" style="background: rgba(255,255,255,0.02);">
                                <div class="overflow-hidden me-2" style="min-width: 0;">
                                    <div class="fw-semibold text-white text-truncate" style="font-size: 0.80rem;">${escapeHtml(art.name)}</div>
                                    <small class="text-secondary" style="font-size: 0.68rem;">${art.playsA} streams en ${dataA.label}</small>
                                </div>
                                <span class="badge rounded-pill flex-shrink-0" style="background: rgba(34,197,94,0.15); color: #4ade80; font-size: 0.70rem;">
                                    ${art.type === 'new' ? '<i class="fa-solid fa-sparkles me-1"></i>Nuevo' : `+${art.rankDelta} pos (#${art.rankA})`}
                                </span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>

            <!-- Artistas que Bajaron -->
            <div class="col-12 col-md-6">
                <div class="home-card p-2.5 h-100">
                    <div class="d-flex align-items-center justify-content-between mb-2 pb-1 border-bottom border-secondary border-opacity-10">
                        <span class="fw-bold text-danger" style="font-size: 0.78rem;">
                            <i class="fa-solid fa-arrow-trend-down me-1"></i> Bajaron Posiciones
                        </span>
                        <span class="badge bg-danger bg-opacity-25 text-danger" style="font-size: 0.65rem;">Top Descensos</span>
                    </div>
                    <div class="d-flex flex-column gap-1.5">
                        ${artistsDown.length === 0 ? '<div class="text-secondary small text-center py-2">Sin descensos notables</div>' : ''}
                        ${artistsDown.map(art => `
                            <div class="d-flex align-items-center justify-content-between p-1.5 rounded" style="background: rgba(255,255,255,0.02);">
                                <div class="overflow-hidden me-2" style="min-width: 0;">
                                    <div class="fw-semibold text-white text-truncate" style="font-size: 0.80rem;">${escapeHtml(art.name)}</div>
                                    <small class="text-secondary" style="font-size: 0.68rem;">#${art.rankA} (antes #${art.rankB})</small>
                                </div>
                                <span class="badge rounded-pill flex-shrink-0" style="background: rgba(239,68,68,0.15); color: #f87171; font-size: 0.70rem;">
                                    ${art.rankDelta} pos
                                </span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
        </div>
    `;
}
window.runPeriodComparison = runPeriodComparison;

// ----------------------------------------------------
// TAREA 6: EXPORTACIÓN DEL TOP ACTUAL A CSV Y JSON
// ----------------------------------------------------
function exportCurrentTop(format = 'csv') {
    if (!currentLoadedItems || currentLoadedItems.length === 0) {
        alert('No hay elementos cargados en el listado para exportar.');
        return;
    }

    const typeLabel = currentType === 'tracks' ? 'canciones' : (currentType === 'artists' ? 'artistas' : (currentType === 'albums' ? 'albumes' : 'recientes'));
    const periodLabel = getRangeLabel(currentRange).replace(/[^a-zA-Z0-9_-]/g, '_');
    const timestamp = new Date().toISOString().split('T')[0];
    const filename = `SpotiTracker_${typeLabel}_${periodLabel}_${timestamp}.${format}`;

    if (format === 'json') {
        const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(currentLoadedItems, null, 2));
        const downloadAnchor = document.createElement('a');
        downloadAnchor.setAttribute('href', dataStr);
        downloadAnchor.setAttribute('download', filename);
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        return;
    }

    // CSV format
    let csvRows = [];
    if (currentType === 'tracks') {
        csvRows.push(['Posicion', 'Cancion', 'Artista', 'Album', 'Streams', 'URI']);
        currentLoadedItems.forEach((t, i) => {
            const artist = t.artist ? (t.artist.name || t.artist['#text'] || t.artist) : '';
            const album = t.album ? (t.album['#text'] || t.album.name || t.album) : '';
            csvRows.push([
                i + 1,
                `"${(t.name || '').replace(/"/g, '""')}"`,
                `"${(artist || '').replace(/"/g, '""')}"`,
                `"${(album || '').replace(/"/g, '""')}"`,
                t.playcount || t.plays || 0,
                `"${t.uri || ''}"`
            ]);
        });
    } else if (currentType === 'artists') {
        csvRows.push(['Posicion', 'Artista', 'Streams']);
        currentLoadedItems.forEach((a, i) => {
            csvRows.push([
                i + 1,
                `"${(a.name || '').replace(/"/g, '""')}"`,
                a.playcount || a.plays || 0
            ]);
        });
    } else if (currentType === 'albums') {
        csvRows.push(['Posicion', 'Album', 'Artista', 'Streams']);
        currentLoadedItems.forEach((alb, i) => {
            const artist = alb.artist ? (alb.artist.name || alb.artist['#text'] || alb.artist) : '';
            csvRows.push([
                i + 1,
                `"${(alb.name || '').replace(/"/g, '""')}"`,
                `"${(artist || '').replace(/"/g, '""')}"`,
                alb.playcount || alb.plays || 0
            ]);
        });
    } else {
        csvRows.push(['Posicion', 'Cancion', 'Artista', 'Fecha/Hora']);
        currentLoadedItems.forEach((r, i) => {
            const artist = r.artist ? (r.artist['#text'] || r.artist.name || r.artist) : '';
            const dateStr = r.date ? (r.date['#text'] || new Date(r.date.uts * 1000).toLocaleString()) : '';
            csvRows.push([
                i + 1,
                `"${(r.name || '').replace(/"/g, '""')}"`,
                `"${(artist || '').replace(/"/g, '""')}"`,
                `"${dateStr}"`
            ]);
        });
    }

    const csvContent = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csvRows.map(e => e.join(',')).join('\n'));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', csvContent);
    downloadAnchor.setAttribute('download', filename);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
}
window.exportCurrentTop = exportCurrentTop;

// ----------------------------------------------------
// MINI RETO INTERACTIVO / GANCHO EN PORTADA (HOME HOOK)
// ----------------------------------------------------
let currentHomeHookQuestion = null;

async function generateHomeHookGame(db) {
    const container = document.getElementById('home-hook-body');
    if (!container) return;

    if (!db) {
        try {
            db = await getActiveDatabase();
        } catch (e) {
            console.warn('No se pudo cargar la base para el mini reto:', e);
        }
    }
    if (!db) return;

    const yearlyTops = db.yearlyTops || {};
    const overallTracks = yearlyTops.overall?.tracks || [];
    const overallArtists = yearlyTops.overall?.artists || [];

    if (overallTracks.length < 5) {
        container.innerHTML = '<span class="text-secondary small">Cargando biblioteca musical para tu desafío...</span>';
        return;
    }

    // Modalidades de reto al azar:
    // 0: ¿Cuál de estas 3 canciones has escuchado MÁS veces?
    // 1: ¿A qué artista pertenece esta canción de tu historial?
    // 2: ¿Cuál de estos 3 artistas tiene más reproducciones en tu historia?
    const mode = Math.floor(Math.random() * 3);

    if (mode === 0) {
        // Modo: ¿Cuál canción tiene más streams?
        // Elegir 3 canciones con diferente rango de plays
        const shuffled = [...overallTracks].sort(() => 0.5 - Math.random()).slice(0, 3);
        shuffled.sort((a, b) => (b.plays || 0) - (a.plays || 0));
        const winner = shuffled[0];
        
        // Mezclar las opciones visualmente
        const options = [...shuffled].sort(() => 0.5 - Math.random());
        currentHomeHookQuestion = {
            type: 'plays_track',
            winnerId: winner.name + ':::' + (winner.artist?.name || winner.artist || ''),
            winnerPlays: winner.plays || 0
        };

        container.innerHTML = `
            <div class="mb-2.5">
                <div class="fw-bold text-white mb-1" style="font-size: 0.88rem;">
                    🔥 ¿Cuál de estas canciones has escuchado <span class="text-warning text-decoration-underline">más veces</span>?
                </div>
                <small class="text-secondary" style="font-size: 0.72rem;">Elige una opción para comprobar tus números:</small>
            </div>
            <div class="hook-options-grid" id="hook-options-container">
                ${options.map((opt, i) => {
                    const optId = opt.name + ':::' + (opt.artist?.name || opt.artist || '');
                    const optArtist = opt.artist?.name || opt.artist || '';
                    return `
                        <button type="button" class="btn btn-sm btn-dark text-start p-2 rounded-2 d-flex align-items-center justify-content-between border border-secondary border-opacity-25" style="font-size: 0.78rem; transition: all 0.2s;" onclick="handleHomeHookAnswer('${escapeHtml(optId)}', ${opt.plays || 0})">
                            <span class="text-truncate me-2">
                                <strong class="text-white">${escapeHtml(opt.name)}</strong>
                                <span class="text-secondary ms-1">· ${escapeHtml(optArtist)}</span>
                            </span>
                            <i class="fa-regular fa-circle-question text-secondary flex-shrink-0"></i>
                        </button>
                    `;
                }).join('')}
            </div>
        `;
    } else if (mode === 1) {
        // Modo: Adivina el artista de una canción top
        const candidateTracks = overallTracks.filter(t => (t.artist?.name || t.artist) && t.name).slice(0, 80);
        const randomTrack = candidateTracks[Math.floor(Math.random() * candidateTracks.length)];
        const correctArtist = randomTrack.artist?.name || randomTrack.artist;

        // Escoger 2 artistas falsos
        const otherArtists = overallArtists
            .map(a => a.name || a['#text'] || a)
            .filter(a => a && a !== correctArtist)
            .sort(() => 0.5 - Math.random())
            .slice(0, 2);

        const options = [correctArtist, ...otherArtists].sort(() => 0.5 - Math.random());
        currentHomeHookQuestion = {
            type: 'guess_artist',
            winnerId: correctArtist,
            trackName: randomTrack.name
        };

        container.innerHTML = `
            <div class="mb-2.5">
                <div class="fw-bold text-white mb-1" style="font-size: 0.88rem;">
                    🎵 ¿Quién canta tu tema top <span class="text-info">"${escapeHtml(randomTrack.name)}"</span>?
                </div>
                <small class="text-secondary" style="font-size: 0.72rem;">Selecciona el artista correcto:</small>
            </div>
            <div class="hook-options-grid" id="hook-options-container">
                ${options.map(art => {
                    return `
                        <button type="button" class="btn btn-sm btn-dark text-start p-2 rounded-2 d-flex align-items-center justify-content-between border border-secondary border-opacity-25" style="font-size: 0.78rem; transition: all 0.2s;" onclick="handleHomeHookAnswer('${escapeHtml(art)}', 0)">
                            <span class="text-white fw-semibold text-truncate me-2">${escapeHtml(art)}</span>
                            <i class="fa-regular fa-circle-question text-secondary flex-shrink-0"></i>
                        </button>
                    `;
                }).join('')}
            </div>
        `;
    } else {
        // Modo: ¿Cuál de estos 3 artistas tiene más reproducciones?
        const shuffled = [...overallArtists].filter(a => a.plays || a.playcount).sort(() => 0.5 - Math.random()).slice(0, 3);
        shuffled.sort((a, b) => ((b.plays || b.playcount || 0) - (a.plays || a.playcount || 0)));
        const winner = shuffled[0];
        const winnerName = winner.name || winner['#text'] || winner;
        const winnerPlays = winner.plays || winner.playcount || 0;

        const options = [...shuffled].sort(() => 0.5 - Math.random());
        currentHomeHookQuestion = {
            type: 'plays_artist',
            winnerId: winnerName,
            winnerPlays: winnerPlays
        };

        container.innerHTML = `
            <div class="mb-2.5">
                <div class="fw-bold text-white mb-1" style="font-size: 0.88rem;">
                    👑 ¿Cuál artista tiene <span class="text-primary text-decoration-underline">más reproducciones</span> en tu historial?
                </div>
                <small class="text-secondary" style="font-size: 0.72rem;">Elige a tu rey o reina de streams:</small>
            </div>
            <div class="hook-options-grid" id="hook-options-container">
                ${options.map(opt => {
                    const name = opt.name || opt['#text'] || opt;
                    const plays = opt.plays || opt.playcount || 0;
                    return `
                        <button type="button" class="btn btn-sm btn-dark text-start p-2 rounded-2 d-flex align-items-center justify-content-between border border-secondary border-opacity-25" style="font-size: 0.78rem; transition: all 0.2s;" onclick="handleHomeHookAnswer('${escapeHtml(name)}', ${plays})">
                            <span class="text-white fw-semibold text-truncate me-2">${escapeHtml(name)}</span>
                            <i class="fa-regular fa-circle-question text-secondary flex-shrink-0"></i>
                        </button>
                    `;
                }).join('')}
            </div>
        `;
    }
}

function handleHomeHookAnswer(selectedId, selectedPlays) {
    if (!currentHomeHookQuestion) return;
    const container = document.getElementById('home-hook-body');
    if (!container) return;

    const isCorrect = selectedId === currentHomeHookQuestion.winnerId;

    if (isCorrect) {
        if (typeof confetti === 'function') {
            confetti({ particleCount: 40, spread: 60, origin: { y: 0.3 } });
        }
    }

    let detailMsg = '';
    if (currentHomeHookQuestion.type === 'plays_track') {
        detailMsg = `Tiene <strong>${formatNumber(currentHomeHookQuestion.winnerPlays)}</strong> reproducciones en tu cuenta.`;
    } else if (currentHomeHookQuestion.type === 'guess_artist') {
        detailMsg = `El artista correcto es <strong>${escapeHtml(currentHomeHookQuestion.winnerId)}</strong>.`;
    } else {
        detailMsg = `Tiene un total de <strong>${formatNumber(currentHomeHookQuestion.winnerPlays)}</strong> streams registrados.`;
    }

    container.innerHTML = `
        <div class="p-3 rounded-2 text-center ${isCorrect ? 'bg-success bg-opacity-15 border border-success border-opacity-40' : 'bg-danger bg-opacity-15 border border-danger border-opacity-40'}">
            <div class="fs-4 mb-1">${isCorrect ? '🎉 ¡Acertaste!' : '😅 ¡Casi!'}</div>
            <div class="text-white small mb-2">${detailMsg}</div>
            <button type="button" class="btn btn-sm btn-outline-brand rounded-pill px-3 py-1 fw-semibold text-white" style="font-size: 0.76rem;" onclick="generateHomeHookGame()">
                <i class="fa-solid fa-play me-1"></i> Siguiente desafío
            </button>
        </div>
    `;
}
window.generateHomeHookGame = generateHomeHookGame;
window.handleHomeHookAnswer = handleHomeHookAnswer;

// ----------------------------------------------------
// WRAPPED DE DICIEMBRE: PISTAS QUINCENALES (en Mi Progreso)
// ----------------------------------------------------
const WRAPPED_HINTS_KEY = 'spotitracker_wrapped_hints_v1';
const MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

function getWrappedState() {
    try {
        const s = JSON.parse(localStorage.getItem(WRAPPED_HINTS_KEY) || '{}');
        return { used: s.used || {} };
    } catch (e) { return { used: {} }; }
}
function saveWrappedState(st) {
    try { localStorage.setItem(WRAPPED_HINTS_KEY, JSON.stringify(st)); } catch (e) {}
}
function getQuincenaInfo(date = new Date()) {
    const y = date.getFullYear();
    const m = date.getMonth();
    const half = date.getDate() <= 15 ? 1 : 2;
    const next = half === 1 ? new Date(y, m, 16, 0, 0, 0) : new Date(y, m + 1, 1, 0, 0, 0);
    return { key: `${y}-${String(m + 1).padStart(2, '0')}-Q${half}`, ordinal: y * 24 + m * 2 + half, next };
}

function entryName(x) {
    if (!x) return '';
    if (typeof x === 'string') return x;
    return x.name || x['#text'] || '';
}
function entryArtist(x) {
    if (!x || !x.artist) return '';
    return typeof x.artist === 'string' ? x.artist : (x.artist.name || x.artist['#text'] || '');
}

function getFirstWednesdayOfDecember(year = new Date().getFullYear()) {
    const dec1Day = new Date(year, 11, 1).getDay();
    return 1 + ((3 - dec1Day + 7) % 7);
}
window.getFirstWednesdayOfDecember = getFirstWednesdayOfDecember;

function buildWrappedHints(db) {
    const hints = [];
    const y2026 = db?.yearlyTops?.['2026'] || {};
    const tracks = (y2026.tracks || []).slice();
    const artists = (y2026.artists || []).slice();
    const albums = (y2026.albums || []).slice();

    // Sumar escuchas recientes (delta Last.fm) a las listas del año
    const addDelta = (list, keyFn, nameFn) => {
        const map = new Map(list.map(it => [keyFn(it), { ...it, plays: it.plays || 0 }]));
        (lastFmRecentDelta || []).forEach(t => {
            if (!t?.date?.uts) return;
            const nm = nameFn(t);
            if (!nm) return;
            const k = normalizeKey(nm.name) + ':::' + normalizeKey(nm.artist || '');
            if (map.has(k)) map.get(k).plays += 1;
            else map.set(k, { name: nm.name, artist: nm.artist, plays: 1 });
        });
        return Array.from(map.values()).sort((a, b) => (b.plays || 0) - (a.plays || 0));
    };
    const trackList = addDelta(tracks, it => normalizeKey(entryName(it)) + ':::' + normalizeKey(entryArtist(it)),
        t => ({ name: t.name, artist: t.artist ? (t.artist['#text'] || t.artist.name || '') : '' }));
    const artistMap = new Map();
    artists.forEach(a => artistMap.set(normalizeKey(entryName(a)), { name: entryName(a), plays: a.plays || 0 }));
    (lastFmRecentDelta || []).forEach(t => {
        if (!t?.date?.uts) return;
        const an = t.artist ? (t.artist['#text'] || t.artist.name || '') : '';
        if (!an) return;
        const k = normalizeKey(an);
        if (artistMap.has(k)) artistMap.get(k).plays += 1; else artistMap.set(k, { name: an, plays: 1 });
    });
    const artistList = Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays);

    if (artistList[0]) {
        const n = artistList[0].name;
        hints.push(`Tu artista #1 de 2026 empieza con la letra «${n.charAt(0).toUpperCase()}» y su nombre tiene ${n.length} caracteres.`);
    }
    if (trackList[0]) {
        const floor = Math.max(10, Math.floor((trackList[0].plays || 0) / 10) * 10);
        hints.push(`Tu canción del año ya superó las ${formatNumber(floor)} reproducciones… y sigue sumando.`);
    }
    if (artistList.length >= 5) {
        const pick = artistList[1 + (new Date().getDate() % 4)];
        hints.push(`Uno de tus 5 artistas más escuchados de 2026 es «${pick.name}». ¿En qué lugar quedará?`);
    }
    if (albums.length) {
        const al = albums[0];
        const an = entryArtist(al);
        if (an) hints.push(`Tu álbum más escuchado de 2026 es de «${an}».`);
    }
    const months = y2026.months || {};
    const monthTotals = Object.entries(months).map(([mk, v]) => {
        const sum = (v?.tracks || []).reduce((acc, t) => acc + (t.plays || 0), 0);
        return [parseInt(mk, 10), sum];
    }).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]);
    if (monthTotals.length) {
        hints.push(`Tu mes más intenso de 2026 hasta ahora fue ${MESES_ES[monthTotals[0][0] - 1]}.`);
    }
    if (trackList.length) {
        hints.push(`Ya escuchaste al menos ${formatNumber(trackList.length)} canciones distintas en 2026. El Wrapped las pondrá en orden.`);
    }
    const wrappedReleaseDay = getFirstWednesdayOfDecember(2026);
    hints.push(`El Wrapped llegará el primer miércoles de diciembre (${wrappedReleaseDay} de diciembre) con tu canción del año, tus artistas top, tu mes pico y un final sorpresa.`);
    return hints;
}

function renderWrappedTeaser() {
    const box = document.getElementById('wrapped-teaser');
    if (!box) return;

    if (isDemoMode()) {
        box.innerHTML = '';
        return;
    }

    const wrappedStatus = getUserFeatureStatus('wrapped');
    if (wrappedStatus !== 'approved') {
        const isPending = wrappedStatus === 'pending';
        box.innerHTML = `
            <div class="p-3 rounded-3" style="background: linear-gradient(135deg, rgba(168,85,247,0.14), rgba(236,72,153,0.08)); border: 1px solid rgba(168,85,247,0.35);">
                <div class="d-flex align-items-center justify-content-between gap-3 flex-wrap">
                    <div style="min-width: 0;">
                        <div class="fw-bold text-white" style="font-size: 0.95rem;"><i class="fa-solid fa-gift text-warning me-2"></i>Wrapped 2026 & Pistas Musicales</div>
                        <div class="text-secondary mt-1" style="font-size: 0.76rem;">
                            ${isPending
                                ? '⏳ Solicitud enviada. Esperando aprobación del administrador para desbloquear tus pistas.'
                                : '🔒 Función exclusiva bajo aprobación del administrador.'}
                        </div>
                    </div>
                    <button type="button" class="btn btn-sm ${isPending ? 'btn-outline-warning' : 'btn-brand'} rounded-pill px-3 py-1.5 fw-semibold text-nowrap" style="font-size: 0.78rem;" onclick="openFeatureRequestModal('wrapped')">
                        <i class="fa-solid ${isPending ? 'fa-clock' : 'fa-paper-plane'} me-1"></i>${isPending ? 'Ver Estado' : 'Solicitar Acceso'}
                    </button>
                </div>
            </div>
        `;
        return;
    }

    const q = getQuincenaInfo();
    const st = getWrappedState();
    const used = !!st.used[q.key];
    const msLeft = q.next.getTime() - Date.now();
    const daysLeft = Math.max(1, Math.ceil(msLeft / 86400000));
    const nextLabel = `${q.next.getDate()} de ${MESES_ES[q.next.getMonth()]}`;
    const hintCount = Object.keys(st.used).length;
    const status = used
        ? `Ya viste la pista de esta quincena. Próxima: <strong class="text-white">${nextLabel}</strong> (en ${daysLeft} día${daysLeft === 1 ? '' : 's'}).`
        : '¡Tienes una pista disponible esta quincena!';

    const now = new Date();
    // Fecha de estreno oficial del Wrapped Anual: primer miércoles de diciembre
    const releaseDay = getFirstWednesdayOfDecember(2026);
    const isWrappedReleased = (now.getFullYear() > 2026) || (now.getFullYear() === 2026 && now.getMonth() === 11 && now.getDate() >= releaseDay);

    if (isWrappedReleased) {
        box.innerHTML = `
            <div class="p-3 rounded-3" style="background: linear-gradient(135deg, rgba(168,85,247,0.28), rgba(56,189,248,0.16)); border: 1px solid rgba(192,132,252,0.55); box-shadow: 0 12px 32px rgba(168,85,247,0.18);">
                <div class="d-flex align-items-center justify-content-between gap-3 flex-wrap">
                    <div style="min-width: 0;">
                        <div class="fw-bold text-white" style="font-size: 0.98rem;"><i class="fa-solid fa-sparkles text-info me-2"></i>¡Tu Wrapped 2026 ya está aquí!</div>
                        <div class="text-white text-opacity-75 mt-1" style="font-size: 0.76rem;">Tu canción del año, artistas top, mes pico y tarjeta resumen lista para compartir.</div>
                    </div>
                    <div class="d-flex align-items-center gap-2 flex-wrap">
                        <button type="button" class="btn btn-sm btn-brand rounded-pill px-3 py-1.5 fw-semibold text-nowrap" style="font-size: 0.78rem;" onclick="openAnnualWrapped('2026')">
                            <i class="fa-solid fa-play me-1"></i>Abrir Wrapped 2026
                        </button>
                        <button type="button" class="btn btn-sm btn-outline-light rounded-pill px-3 py-1.5 fw-semibold text-nowrap" style="font-size: 0.74rem;" onclick="openWrappedHint()">
                            <i class="fa-solid fa-eye me-1"></i>Pistas (${hintCount})
                        </button>
                    </div>
                </div>
            </div>
        `;
        return;
    }

    box.innerHTML = `
        <div class="p-3 rounded-3" style="background: linear-gradient(135deg, rgba(168,85,247,0.18), rgba(236,72,153,0.10)); border: 1px solid rgba(168,85,247,0.4);">
            <div class="d-flex align-items-center justify-content-between gap-3 flex-wrap">
                <div style="min-width: 0;">
                    <div class="fw-bold text-white" style="font-size: 0.95rem;"><i class="fa-solid fa-gift text-primary me-2"></i>Wrapped 2026 · Se está cocinando 🍳</div>
                    <div class="text-secondary mt-1" style="font-size: 0.76rem;">${status}</div>
                    <div class="text-secondary" style="font-size: 0.70rem;">Pistas descubiertas: ${hintCount} · 2 por mes (1 por quincena) · Estreno: ${releaseDay} de diciembre (primer miércoles)</div>
                </div>
                <button type="button" class="btn btn-sm ${used ? 'btn-outline-light' : 'btn-brand'} rounded-pill px-3 py-1.5 fw-semibold text-nowrap" style="font-size: 0.78rem;" onclick="openWrappedHint()">
                    <i class="fa-solid ${used ? 'fa-eye' : 'fa-magnifying-glass'} me-1"></i>${used ? 'Ver mis pistas' : 'Descubrir pista'}
                </button>
            </div>
        </div>
    `;
}

async function openWrappedHint() {
    if (isDemoMode()) return;
    if (getUserFeatureStatus('wrapped') !== 'approved') {
        openFeatureRequestModal('wrapped');
        return;
    }

    const q = getQuincenaInfo();
    const st = getWrappedState();
    const alreadyUsed = !!st.used[q.key];

    let hint = st.used[q.key]?.text || '';
    if (!alreadyUsed) {
        let db = null;
        try { db = await getActiveDatabase(); } catch (e) {}
        const hints = buildWrappedHints(db);
        hint = hints[q.ordinal % hints.length];
        st.used[q.key] = { text: hint, at: new Date().toISOString() };
        saveWrappedState(st);
    }

    const prev = Object.entries(st.used).filter(([k]) => k !== q.key).sort((a, b) => b[0].localeCompare(a[0]));
    const body = document.getElementById('wrapped-hint-body');
    if (body) {
        body.innerHTML = `
            <div class="p-3 rounded-3 text-center mb-3" style="background: rgba(168,85,247,0.12); border: 1px solid rgba(168,85,247,0.35);">
                <div style="font-size: 2rem;">🔮</div>
                <div class="text-secondary text-uppercase fw-bold mt-1" style="font-size: 0.65rem; letter-spacing: 0.08em;">Pista de esta quincena</div>
                <div class="text-white fw-semibold mt-1" style="font-size: 0.92rem;">${escapeHtml(hint)}</div>
            </div>
            <div class="text-secondary text-center" style="font-size: 0.72rem;">Próxima pista: <strong class="text-white">${q.next.getDate()} de ${MESES_ES[q.next.getMonth()]}</strong></div>
            ${prev.length ? `
                <div class="mt-3 pt-2 border-top border-secondary border-opacity-15">
                    <div class="text-secondary fw-semibold mb-1" style="font-size: 0.72rem;">Pistas anteriores desbloqueadas</div>
                    ${prev.map(([k, v]) => `<div class="text-secondary mb-1" style="font-size: 0.74rem;">• ${escapeHtml(v.text || '')}</div>`).join('')}
                </div>` : ''}
        `;
    }
    const modalEl = document.getElementById('wrappedHintModal');
    if (modalEl) bootstrap.Modal.getOrCreateInstance(modalEl).show();
    renderWrappedTeaser();
    if (!alreadyUsed && typeof confetti === 'function') {
        confetti({ particleCount: 50, spread: 70, origin: { y: 0.5 } });
    }
}
window.openWrappedHint = openWrappedHint;
window.openWrappedHintModal = openWrappedHint;
window.renderWrappedTeaser = renderWrappedTeaser;

// ----------------------------------------------------
// WRAPPED ANUAL 2026: EXPERIENCIA STORY INTERACTIVA
// ----------------------------------------------------
let annualWrappedState = { year: '2026', slide: 0, data: null };

function getAnnualWrappedData(db, year = '2026') {
    const yData = db?.yearlyTops?.[year] || {};
    const trackMap = new Map();
    const artistMap = new Map();
    const albumMap = new Map();

    (yData.tracks || []).forEach(t => {
        const name = entryName(t);
        const artist = entryArtist(t);
        if (!name || !artist) return;
        const key = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        trackMap.set(key, { name, artist, plays: t.plays || 0, coverKey: `track::${normalizeKey(name)}::${normalizeKey(artist)}` });
    });

    (yData.artists || []).forEach(a => {
        const name = entryName(a);
        if (!name) return;
        const key = normalizeKey(name);
        artistMap.set(key, { name, plays: a.plays || 0, coverKey: `artist::${key}::` });
    });

    (yData.albums || []).forEach(al => {
        const name = entryName(al);
        const artist = entryArtist(al);
        if (!name) return;
        const key = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
        albumMap.set(key, { name, artist, plays: al.plays || 0, coverKey: `album::${normalizeKey(name)}::${normalizeKey(artist)}` });
    });

    const monthlyCounts = Array(12).fill(0);
    Object.entries(yData.months || {}).forEach(([mk, mv]) => {
        const idx = parseInt(mk, 10) - 1;
        if (idx >= 0 && idx < 12) {
            const mPlays = Number(mv?.plays) || (mv?.tracks || []).reduce((acc, t) => acc + (t.plays || 0), 0);
            monthlyCounts[idx] += mPlays;
        }
    });

    let deltaCount = 0;
    let deltaMs = 0;
    const cutoffMs = Date.parse(window.TuneTrackerStats?.getDbCutoffIso?.(db) || db?.summary?.lastStream || '2026-10-16T00:39:28.526Z') || 0;
    (lastFmRecentDelta || []).forEach(t => {
        const tsMs = window.TuneTrackerStats?.extractTimestampMs?.(t) || ((parseInt(t?.date?.uts || t?.uts, 10) || 0) * 1000);
        if (!tsMs || tsMs <= cutoffMs) return;
        const d = new Date(tsMs);
        if (String(d.getFullYear()) !== String(year)) return;
        deltaCount++;
        deltaMs += (Number(t.duration_ms || 0) > 0 ? Number(t.duration_ms) : 210000);
        monthlyCounts[d.getMonth()] += 1;

        const name = entryName(t);
        const artist = entryArtist(t);
        const album = t.album ? entryName(t.album) : '';
        if (name && artist) {
            const tk = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
            const prevT = trackMap.get(tk) || { name, artist, plays: 0, coverKey: `track::${normalizeKey(name)}::${normalizeKey(artist)}` };
            prevT.plays += 1;
            trackMap.set(tk, prevT);
        }
        if (artist) {
            const ak = normalizeKey(artist);
            const prevA = artistMap.get(ak) || { name: artist, plays: 0, coverKey: `artist::${ak}::` };
            prevA.plays += 1;
            artistMap.set(ak, prevA);
        }
        if (album) {
            const alk = `${normalizeKey(album)}:::${normalizeKey(artist)}`;
            const prevAl = albumMap.get(alk) || { name: album, artist, plays: 0, coverKey: `album::${normalizeKey(album)}::${normalizeKey(artist)}` };
            prevAl.plays += 1;
            albumMap.set(alk, prevAl);
        }
    });

    // Unificar estadísticas con Era Tidal y ajustes manuales del año
    let tidalTrackAdded = 0;
    if (typeof tidalEstimates !== 'undefined' && tidalEstimates) {
        Object.values(tidalEstimates.tracks || {}).forEach(t => {
            const addPlays = Number(t?.years?.[year]) || 0;
            if (!addPlays) return;
            tidalTrackAdded += addPlays;
            const name = t.name || '';
            const artist = t.artist || '';
            if (name && artist) {
                const tk = `${normalizeKey(name)}:::${normalizeKey(artist)}`;
                const prevT = trackMap.get(tk) || { name, artist, plays: 0, coverKey: `track::${normalizeKey(name)}::${normalizeKey(artist)}` };
                prevT.plays += addPlays;
                trackMap.set(tk, prevT);
            }
            if (t.album && artist) {
                const alk = `${normalizeKey(t.album)}:::${normalizeKey(artist)}`;
                const prevAl = albumMap.get(alk) || { name: t.album, artist, plays: 0, coverKey: `album::${normalizeKey(t.album)}::${normalizeKey(artist)}` };
                prevAl.plays += addPlays;
                albumMap.set(alk, prevAl);
            }
            if (t.months && typeof t.months === 'object') {
                Object.entries(t.months).forEach(([ym, cnt]) => {
                    if (ym.startsWith(`${year}-`)) {
                        const mIdx = parseInt(ym.slice(5, 7), 10) - 1;
                        if (mIdx >= 0 && mIdx < 12) monthlyCounts[mIdx] += Number(cnt) || 0;
                    }
                });
            }
        });

        Object.entries(tidalEstimates.artists || {}).forEach(([artName, a]) => {
            const addPlays = Number(a?.years?.[year]) || 0;
            if (!addPlays || !artName) return;
            const ak = normalizeKey(artName);
            const prevA = artistMap.get(ak) || { name: artName, plays: 0, coverKey: `artist::${ak}::` };
            prevA.plays += addPlays;
            artistMap.set(ak, prevA);
        });
    }

    const tracks = Array.from(trackMap.values()).sort((a, b) => b.plays - a.plays);
    const artists = Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays);
    const albums = Array.from(albumMap.values()).sort((a, b) => b.plays - a.plays);
    const sumTracks = tracks.reduce((acc, t) => acc + (t.plays || 0), 0);
    const totalStreams = (Number(yData.plays) ? Number(yData.plays) + deltaCount + tidalTrackAdded : (deltaCount + tidalTrackAdded)) || sumTracks;
    const deltaHours = (deltaMs / 3600000) + (tidalTrackAdded * 3.5 / 60);
    const totalHours = Math.round(Number(yData.hours) ? Number(yData.hours) + deltaHours : (deltaCount > 0 ? deltaHours : (totalStreams * 3.5 / 60)));

    let peakIdx = 0;
    monthlyCounts.forEach((val, idx) => {
        if (val > monthlyCounts[peakIdx]) peakIdx = idx;
    });
    const peakMonthName = MESES_ES[peakIdx] ? MESES_ES[peakIdx].charAt(0).toUpperCase() + MESES_ES[peakIdx].slice(1) : 'Octubre';

    return {
        year,
        totalStreams,
        totalHours,
        distinctTracks: tracks.length,
        distinctArtists: artists.length,
        tracks: tracks.slice(0, 5),
        artists: artists.slice(0, 5),
        albums: albums.slice(0, 5),
        monthlyCounts,
        peakIdx,
        peakMonthName,
        peakMonthPlays: monthlyCounts[peakIdx] || 0
    };
}

async function resolveWrappedArtwork(name, artist, type, coverKey, elementId) {
    if (!name) return null;
    const cached = artCache[coverKey];
    const isSpotifyOfficial = typeof cached === 'string' && cached.includes('scdn.co');
    if (type === 'artist' ? isSpotifyOfficial : (typeof cached === 'string' && !cached.startsWith('data:image/svg'))) {
        const el = elementId ? document.getElementById(elementId) : null;
        if (el) el.src = cached;
        return cached;
    }

    let url = await resolveSpotifyArtwork(name, artist, type, elementId);
    if (!url && type !== 'artist' && navigator.onLine) {
        try {
            const term = artist ? `${name} ${artist}` : name;
            const entity = type === 'album' ? 'album' : 'song';
            const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(term)}&entity=${entity}&limit=1`);
            if (res.ok) {
                const json = await res.json();
                const raw = json?.results?.[0]?.artworkUrl100;
                if (raw) {
                    url = raw.replace('100x100bb', '600x600bb');
                    artCache[coverKey] = url;
                    saveArtCache();
                }
            }
        } catch (e) {}
    }

    if (url && elementId) {
        const el = document.getElementById(elementId);
        if (el) el.src = url;
    }
    return url;
}

async function openAnnualWrapped(year = '2026') {
    if (isDemoMode()) return;
    if (getUserFeatureStatus('wrapped') !== 'approved') {
        openFeatureRequestModal('wrapped');
        return;
    }

    const dialog = document.getElementById('annualWrappedDialog');
    const body = document.getElementById('wrapped-story-body');
    if (!dialog || !body) return;

    body.innerHTML = '<div class="text-center py-5 text-secondary"><span class="spinner-border spinner-border-sm text-info me-2"></span>Preparando tu Wrapped ' + escapeHtml(year) + '...</div>';
    if (!dialog.open) dialog.showModal();

    let db = null;
    try {
        const [loadedDb] = await Promise.all([
            getActiveDatabase(true),
            typeof loadTidalEstimates === 'function' ? loadTidalEstimates() : Promise.resolve(),
            typeof fetchLastFmDelta === 'function' ? fetchLastFmDelta() : Promise.resolve()
        ]);
        db = loadedDb;
    } catch (e) {}
    const data = getAnnualWrappedData(db, year);
    annualWrappedState = { year, slide: 0, data };

    renderWrappedSlide(0);
    if (typeof confetti === 'function') {
        confetti({ particleCount: 65, spread: 75, origin: { y: 0.55 } });
    }

    // Pre-cargar portadas de Top 5 canciones, Top 5 artistas (Spotify API) y Top 5 álbumes
    Promise.all([
        ...data.tracks.map((t, i) => resolveWrappedArtwork(t.name, t.artist, 'track', t.coverKey, i === 0 ? 'wrapped-hero-track-img' : `wrapped-top-track-img-${i}`).then(url => {
            if (url) {
                const thumbEl = document.getElementById(`wrapped-top-track-img-${i}`);
                if (thumbEl) thumbEl.src = url;
                const shareTrkEl = document.getElementById(`wrapped-share-track-${i}`);
                if (shareTrkEl) shareTrkEl.src = url;
            }
        })),
        ...data.artists.map((a, i) => resolveWrappedArtwork(a.name, '', 'artist', a.coverKey, i === 0 ? 'wrapped-hero-artist-img' : `wrapped-top-artist-img-${i}`).then(url => {
            if (url && i === 0) {
                const shareArtEl = document.getElementById('wrapped-share-artist-img');
                if (shareArtEl) shareArtEl.src = url;
            }
        })),
        ...data.albums.map((al, i) => resolveWrappedArtwork(al.name, al.artist, 'album', al.coverKey, `wrapped-share-album-${i}`))
    ]).catch(() => {});
}

function renderWrappedSlide(index) {
    const shell = document.getElementById('wrapped-story-shell');
    const body = document.getElementById('wrapped-story-body');
    const counter = document.getElementById('wrapped-slide-counter');
    const prevBtn = document.getElementById('wrapped-btn-prev');
    const nextBtn = document.getElementById('wrapped-btn-next');
    const segs = document.querySelectorAll('#wrapped-progress-track .wrapped-progress-seg');
    const data = annualWrappedState.data;
    if (!shell || !body || !data) return;

    const slide = Math.max(0, Math.min(3, index));
    annualWrappedState.slide = slide;
    shell.setAttribute('data-slide', String(slide));

    segs.forEach((seg, idx) => {
        seg.classList.toggle('done', idx < slide);
        seg.classList.toggle('active', idx === slide);
    });
    if (counter) counter.textContent = `${slide + 1} / 4`;
    if (prevBtn) prevBtn.disabled = slide === 0;
    if (nextBtn) {
        nextBtn.innerHTML = slide === 3
            ? 'Finalizar<i class="fa-solid fa-check ms-1"></i>'
            : 'Siguiente';
    }

    const topTrack = data.tracks[0];
    const topArtist = data.artists[0];
    const trackCover = topTrack ? (artCache[topTrack.coverKey] || FALLBACK_ART_SVG) : '/logo.png';
    const artistCover = topArtist ? (artCache[topArtist.coverKey] || FALLBACK_ART_SVG) : '/logo.png';

    if (slide === 0) {
        body.innerHTML = `
            <div class="text-center my-auto py-2">
                <div class="badge rounded-pill px-3 py-1 mb-3" style="background: rgba(168,85,247,0.18); color: #e9d5ff; border: 1px solid rgba(192,132,252,0.4); font-size: 0.68rem; letter-spacing: 0.08em;">EDICIÓN ANUAL ${escapeHtml(data.year)}</div>
                <h2 class="fw-bold text-white mb-2" style="font-size: 1.85rem; letter-spacing: -0.04em; line-height: 1.12;">Tu Wrapped ${escapeHtml(data.year)}<br>ya está aquí</h2>
                <p class="text-white text-opacity-75 mb-4" style="font-size: 0.82rem;">Un recorrido por los sonidos, artistas y momentos que definieron tu año.</p>

                <div class="wrapped-glass-box mb-4">
                    <div class="fw-bold text-white" style="font-size: 2.5rem; letter-spacing: -0.04em; line-height: 1;">${formatNumber(data.totalStreams)}</div>
                    <div class="text-info fw-semibold mt-1" style="font-size: 0.8rem;">streams este año</div>
                    <div class="d-flex justify-content-center gap-3 mt-3 pt-2 border-top border-light border-opacity-10" style="font-size: 0.74rem;">
                        <span class="text-white text-opacity-75"><strong class="text-white">${formatNumber(data.totalHours)} h</strong> de música</span>
                        <span class="text-white text-opacity-75"><strong class="text-white">${formatNumber(data.distinctArtists)}</strong> artistas</span>
                    </div>
                </div>

                <button type="button" class="btn btn-brand rounded-pill px-4 py-2 fw-semibold" style="font-size: 0.86rem;" onclick="nextWrappedSlide()">
                    Comenzar mi viaje
                </button>
            </div>
        `;
    } else if (slide === 1) {
        const top5Html = data.tracks.map((t, i) => {
            const thumb = artCache[t.coverKey] || FALLBACK_ART_SVG;
            return `
            <div class="d-flex align-items-center gap-2 py-1.5 ${i < data.tracks.length - 1 ? 'border-bottom border-light border-opacity-10' : ''}">
                <span class="fw-bold ${i === 0 ? 'text-warning' : 'text-secondary'}" style="width: 20px; font-size: 0.76rem;">#${i + 1}</span>
                <img id="wrapped-top-track-img-${i}" src="${thumb}" alt="${escapeHtml(t.name)}" style="width: 30px; height: 30px; border-radius: 7px; object-fit: cover; flex-shrink: 0; border: 1px solid rgba(255,255,255,0.12);" onerror="safeImgError(this)">
                <div class="min-w-0 flex-grow-1">
                    <div class="text-white text-truncate fw-semibold" style="font-size: 0.78rem;">${escapeHtml(t.name)}</div>
                    <div class="text-secondary text-truncate" style="font-size: 0.68rem;">${escapeHtml(t.artist)}</div>
                </div>
                <span class="text-warning fw-semibold text-nowrap" style="font-size: 0.72rem;">${formatNumber(t.plays)}</span>
            </div>
        `;}).join('');

        body.innerHTML = `
            <div class="my-auto">
                <div class="text-center mb-3">
                    <div class="text-warning text-uppercase fw-bold mb-2" style="font-size: 0.66rem; letter-spacing: 0.1em;"><i class="fa-solid fa-crown me-1"></i>TU CANCIÓN DEL AÑO</div>
                    <img id="wrapped-hero-track-img" src="${trackCover}" class="wrapped-hero-cover mb-2.5" alt="${escapeHtml(topTrack?.name || 'Canción')}" onerror="safeImgError(this)">
                    <h4 class="fw-bold text-white mb-0 text-truncate">${escapeHtml(topTrack?.name || 'Sin datos')}</h4>
                    <div class="text-white text-opacity-75 mb-2" style="font-size: 0.82rem;">${escapeHtml(topTrack?.artist || '')}</div>
                    <span class="badge rounded-pill px-3 py-1" style="background: rgba(245,158,11,0.18); color: #fcd34d; border: 1px solid rgba(245,158,11,0.35); font-size: 0.72rem;">${formatNumber(topTrack?.plays || 0)} reproducciones</span>
                </div>
                <div class="wrapped-glass-box">
                    <div class="text-secondary text-uppercase fw-bold mb-2" style="font-size: 0.62rem; letter-spacing: 0.08em;">TOP 5 CANCIONES DE ${escapeHtml(data.year)}</div>
                    ${top5Html || '<div class="text-secondary small">Sin canciones registradas.</div>'}
                </div>
            </div>
        `;
        data.tracks.forEach((t, i) => {
            if (!artCache[t.coverKey]) {
                resolveWrappedArtwork(t.name, t.artist, 'track', t.coverKey, `wrapped-top-track-img-${i}`).then(url => {
                    if (url && i === 0) {
                        const heroEl = document.getElementById('wrapped-hero-track-img');
                        if (heroEl) heroEl.src = url;
                    }
                });
            }
        });
    } else if (slide === 2) {
        const maxMonth = Math.max(...data.monthlyCounts, 1);
        const monthAbbr = ['E', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
        const barsHtml = data.monthlyCounts.map((count, i) => {
            const pct = count > 0 ? Math.max(10, Math.round((count / maxMonth) * 100)) : 6;
            const isPeak = i === data.peakIdx && count > 0;
            return `
                <div class="wrapped-month-col" title="${MESES_ES[i]}: ${formatNumber(count)} streams">
                    <div class="wrapped-month-bar ${isPeak ? 'peak' : ''}" style="height: ${pct}%;"></div>
                    <span style="font-size: 0.56rem; color: ${isPeak ? '#38bdf8' : 'rgba(255,255,255,0.45)'}; font-weight: ${isPeak ? '700' : '500'};">${monthAbbr[i]}</span>
                </div>
            `;
        }).join('');

        const next4Html = data.artists.slice(1, 5).map((a, i) => {
            const thumb = (artCache[a.coverKey] && artCache[a.coverKey].includes('scdn.co')) ? artCache[a.coverKey] : FALLBACK_ART_SVG;
            return `
            <div class="col-6" style="min-width: 0;">
                <div class="wrapped-artist-subcard">
                    <img id="wrapped-top-artist-img-${i + 1}" src="${thumb}" alt="${escapeHtml(a.name)}" onerror="safeImgError(this)">
                    <div class="min-w-0 flex-grow-1">
                        <div class="text-info fw-bold" style="font-size: 0.64rem; line-height: 1.1;">#${i + 2}</div>
                        <div class="text-white fw-semibold text-truncate" style="font-size: 0.78rem;">${escapeHtml(a.name)}</div>
                        <div class="text-secondary" style="font-size: 0.65rem;">${formatNumber(a.plays)} streams</div>
                    </div>
                </div>
            </div>
        `;}).join('');

        const artistHours = Math.max(1, Math.round(((topArtist?.plays || 0) * 3.5) / 60));
        const officialArtistCover = (topArtist && artCache[topArtist.coverKey] && artCache[topArtist.coverKey].includes('scdn.co')) ? artCache[topArtist.coverKey] : FALLBACK_ART_SVG;
        body.innerHTML = `
            <div class="my-auto">
                <div class="text-info text-uppercase fw-bold mb-2 text-center" style="font-size: 0.66rem; letter-spacing: 0.1em;">TU ARTISTA #1 DE ${escapeHtml(data.year)}</div>
                <div class="wrapped-artist-hero-banner mb-3">
                    <img id="wrapped-hero-artist-img" src="${officialArtistCover}" alt="${escapeHtml(topArtist?.name || 'Artista')}" onerror="safeImgError(this)">
                    <div class="wrapped-artist-hero-overlay">
                        <div class="d-flex align-items-end justify-content-between gap-2">
                            <div class="min-w-0">
                                <span class="badge rounded-pill mb-1" style="background: rgba(56,189,248,0.22); color: #7dd3fc; border: 1px solid rgba(56,189,248,0.45); font-size: 0.62rem;">#1 DEL AÑO</span>
                                <h3 class="fw-bold text-white mb-0 text-truncate" style="letter-spacing: -0.03em;">${escapeHtml(topArtist?.name || 'Sin datos')}</h3>
                            </div>
                            <div class="text-end text-nowrap">
                                <div class="text-info fw-bold" style="font-size: 0.85rem;">${formatNumber(topArtist?.plays || 0)}</div>
                                <div class="text-white text-opacity-75" style="font-size: 0.64rem;">${formatNumber(artistHours)} h juntos</div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="wrapped-glass-box mb-3">
                    <div class="d-flex align-items-center justify-content-between mb-1">
                        <span class="text-secondary text-uppercase fw-bold" style="font-size: 0.62rem; letter-spacing: 0.08em;">MES PICO DE ESCUCHA</span>
                        <span class="text-info fw-bold" style="font-size: 0.76rem;">${escapeHtml(data.peakMonthName)} (${formatNumber(data.peakMonthPlays)})</span>
                    </div>
                    <div class="wrapped-month-bars">${barsHtml}</div>
                </div>
                <div>
                    <div class="text-secondary text-uppercase fw-bold mb-2" style="font-size: 0.62rem; letter-spacing: 0.08em;">TOP 4 SIGUIENTES</div>
                    <div class="row g-2">${next4Html || '<div class="text-secondary small">—</div>'}</div>
                </div>
            </div>
        `;
        data.artists.forEach((a, i) => {
            if (!artCache[a.coverKey] || !artCache[a.coverKey].includes('scdn.co')) {
                resolveWrappedArtwork(a.name, '', 'artist', a.coverKey, i === 0 ? 'wrapped-hero-artist-img' : `wrapped-top-artist-img-${i}`);
            }
        });
    } else if (slide === 3) {
        const officialArtistCover = (topArtist && artCache[topArtist.coverKey] && artCache[topArtist.coverKey].includes('scdn.co')) ? artCache[topArtist.coverKey] : FALLBACK_ART_SVG;
        const tracksLeftHtml = data.tracks.map((tr, i) => `
            <div class="text-truncate py-0.5" style="font-size: 0.72rem;"><span class="text-warning fw-bold me-1.5">${i + 1}</span>${escapeHtml(tr.name)}</div>
        `).join('');
        const artistsRightHtml = data.artists.map((ar, i) => `
            <div class="text-truncate py-0.5" style="font-size: 0.72rem;"><span class="text-info fw-bold me-1.5">${i + 1}</span>${escapeHtml(ar.name)}</div>
        `).join('');

        const albumCoversOnlyHtml = data.albums.slice(0, 5).map((al, i) => {
            const alThumb = artCache[al.coverKey] || FALLBACK_ART_SVG;
            return `<img id="wrapped-share-album-${i}" src="${alThumb}" alt="${escapeHtml(al.name)}" title="${escapeHtml(al.name)}" style="width: 38px; height: 38px; border-radius: 8px; object-fit: cover; flex-shrink: 0;" onerror="safeImgError(this)">`;
        }).join('');

        body.innerHTML = `
            <div class="my-auto">
                <div class="wrapped-share-frame mb-3" id="wrapped-share-card">
                    <div class="d-flex align-items-center justify-content-between mb-1.5">
                        <div class="d-flex align-items-center gap-2">
                            <img src="/logo.png" alt="TuneTracker" style="width: 18px; height: 18px;">
                            <span class="fw-bold text-white" style="font-size: 0.82rem;">TuneTracker</span>
                        </div>
                        <span class="badge rounded-pill" style="background: rgba(168,85,247,0.22); color: #e9d5ff; border: 1px solid rgba(192,132,252,0.4); font-size: 0.62rem;">WRAPPED ${escapeHtml(data.year)}</span>
                    </div>

                    <div class="wrapped-artist-hero-banner compact mb-2">
                        <img id="wrapped-share-artist-img" src="${officialArtistCover}" alt="${escapeHtml(topArtist?.name || 'Artista')}" onerror="safeImgError(this)">
                        <div class="wrapped-artist-hero-overlay" style="padding: 8px 10px;">
                            <div class="d-flex align-items-end justify-content-between gap-2">
                                <div class="min-w-0">
                                    <div class="text-info text-uppercase fw-bold" style="font-size: 0.56rem; letter-spacing: 0.08em;">ARTISTA GANADOR #1</div>
                                    <div class="text-white fw-bold text-truncate" style="font-size: 1.05rem;">${escapeHtml(topArtist?.name || '—')}</div>
                                </div>
                                <span class="badge rounded-pill" style="background: rgba(56,189,248,0.2); color: #7dd3fc; font-size: 0.62rem;">${formatNumber(topArtist?.plays || 0)} streams</span>
                            </div>
                        </div>
                    </div>

                    <div class="row g-2 text-center py-1.5 mb-2.5 rounded-3" style="background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08);">
                        <div class="col-4"><div class="text-white fw-bold" style="font-size: 0.82rem;">${formatNumber(data.totalStreams)}</div><div class="text-secondary" style="font-size: 0.58rem;">Streams</div></div>
                        <div class="col-4"><div class="text-white fw-bold" style="font-size: 0.82rem;">${formatNumber(data.totalHours)}h</div><div class="text-secondary" style="font-size: 0.58rem;">Horas</div></div>
                        <div class="col-4"><div class="text-info fw-bold" style="font-size: 0.82rem;">${escapeHtml(data.peakMonthName.slice(0, 3))}</div><div class="text-secondary" style="font-size: 0.58rem;">Mes Pico</div></div>
                    </div>

                    <div class="row g-2.5 mb-3">
                        <div class="col-6" style="min-width: 0;">
                            <div class="text-warning text-uppercase fw-bold mb-1.5" style="font-size: 0.58rem; letter-spacing: 0.08em;">TOP 5 CANCIONES</div>
                            ${tracksLeftHtml}
                        </div>
                        <div class="col-6" style="min-width: 0;">
                            <div class="text-info text-uppercase fw-bold mb-1.5" style="font-size: 0.58rem; letter-spacing: 0.08em;">TOP 5 ARTISTAS</div>
                            ${artistsRightHtml}
                        </div>
                    </div>

                    <div class="d-flex align-items-center justify-content-center gap-2 pt-1">
                        ${albumCoversOnlyHtml}
                    </div>
                </div>

                <div class="d-flex gap-2">
                    <button type="button" class="btn btn-brand flex-grow-1 rounded-pill py-2 fw-semibold" style="font-size: 0.78rem;" onclick="downloadWrappedShareCard()">
                        <i class="fa-solid fa-download me-1"></i>Descargar imagen
                    </button>
                    <button type="button" class="btn btn-outline-light flex-grow-1 rounded-pill py-2 fw-semibold" style="font-size: 0.78rem; border-color: rgba(255,255,255,0.22);" onclick="shareWrappedSummary()">
                        <i class="fa-solid fa-share-nodes me-1"></i>Compartir
                    </button>
                </div>
            </div>
        `;
        if (topArtist && (!artCache[topArtist.coverKey] || !artCache[topArtist.coverKey].includes('scdn.co'))) {
            resolveWrappedArtwork(topArtist.name, '', 'artist', topArtist.coverKey, 'wrapped-share-artist-img');
        }
        data.albums.forEach((al, i) => {
            if (!artCache[al.coverKey]) {
                resolveWrappedArtwork(al.name, al.artist, 'album', al.coverKey, `wrapped-share-album-${i}`);
            }
        });
        if (typeof confetti === 'function') {
            confetti({ particleCount: 55, spread: 70, origin: { y: 0.6 } });
        }
    }
}

function goToWrappedSlide(index) {
    renderWrappedSlide(index);
}

function nextWrappedSlide() {
    if (annualWrappedState.slide >= 3) {
        document.getElementById('annualWrappedDialog')?.close();
        return;
    }
    renderWrappedSlide(annualWrappedState.slide + 1);
}

function prevWrappedSlide() {
    if (annualWrappedState.slide <= 0) return;
    renderWrappedSlide(annualWrappedState.slide - 1);
}

function loadCanvasImage(url) {
    return new Promise((resolve) => {
        if (!url || url.startsWith('data:image/svg')) return resolve(null);
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = url;
    });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, w, h, r);
    } else {
        ctx.rect(x, y, w, h);
    }
}

function fitCanvasText(ctx, text, maxWidth) {
    let s = String(text || '');
    if (ctx.measureText(s).width <= maxWidth) return s;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxWidth) {
        s = s.slice(0, -1);
    }
    return s + '…';
}

async function downloadWrappedShareCard() {
    const data = annualWrappedState.data;
    if (!data) return;
    const canvas = document.createElement('canvas');
    canvas.width = 900;
    canvas.height = 1200;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const topArtist = data.artists[0];
    const artistUrl = (topArtist && artCache[topArtist.coverKey] && artCache[topArtist.coverKey].includes('scdn.co'))
        ? artCache[topArtist.coverKey]
        : document.getElementById('wrapped-share-artist-img')?.src;

    const [logoImg, artistImg, ...albumImgs] = await Promise.all([
        loadCanvasImage('/logo.png'),
        loadCanvasImage(artistUrl),
        ...data.albums.slice(0, 5).map((al, i) => loadCanvasImage(artCache[al.coverKey] || document.getElementById(`wrapped-share-album-${i}`)?.src))
    ]);

    // 1. Fondo cósmico oscuro + brillos radiales (igual que .wrapped-share-frame)
    const bgGrad = ctx.createLinearGradient(0, 0, 900, 1200);
    bgGrad.addColorStop(0, '#1b152b');
    bgGrad.addColorStop(1, '#0b0c12');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, 900, 1200);

    const glowCyan = ctx.createRadialGradient(810, 96, 10, 810, 96, 420);
    glowCyan.addColorStop(0, 'rgba(56, 189, 248, 0.22)');
    glowCyan.addColorStop(1, 'transparent');
    ctx.fillStyle = glowCyan;
    ctx.fillRect(0, 0, 900, 1200);

    const glowAmber = ctx.createRadialGradient(108, 1140, 10, 108, 1140, 420);
    glowAmber.addColorStop(0, 'rgba(245, 158, 11, 0.16)');
    glowAmber.addColorStop(1, 'transparent');
    ctx.fillStyle = glowAmber;
    ctx.fillRect(0, 0, 900, 1200);

    // Borde exterior redondeado sutil
    drawRoundedRectPath(ctx, 28, 28, 844, 1144, 42);
    ctx.strokeStyle = 'rgba(192, 132, 252, 0.45)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // 2. Header: Logo + TuneTracker + Badge WRAPPED
    if (logoImg) {
        ctx.drawImage(logoImg, 68, 66, 42, 42);
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 34px system-ui, -apple-system, sans-serif';
    ctx.fillText('TuneTracker', logoImg ? 124 : 68, 99);

    drawRoundedRectPath(ctx, 646, 66, 186, 44, 22);
    ctx.fillStyle = 'rgba(168, 85, 247, 0.24)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(192, 132, 252, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#e9d5ff';
    ctx.font = 'bold 21px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`WRAPPED ${data.year}`, 739, 95);
    ctx.textAlign = 'left';

    // 3. Banner Artista Ganador #1 sin bordes + degradado en los bordes
    const bx = 68, by = 142, bw = 764, bh = 310;
    if (artistImg) {
        ctx.save();
        drawRoundedRectPath(ctx, bx, by, bw, bh, 0);
        ctx.clip();
        const scale = Math.max(bw / artistImg.width, bh / artistImg.height);
        const dw = artistImg.width * scale;
        const dh = artistImg.height * scale;
        const dx = bx + (bw - dw) / 2;
        const dy = by + (bh - dh) * 0.22;
        ctx.drawImage(artistImg, dx, dy, dw, dh);

        // Degradado vertical (arriba y abajo)
        const vFade = ctx.createLinearGradient(0, by, 0, by + bh);
        vFade.addColorStop(0, 'rgba(19, 16, 30, 0.72)');
        vFade.addColorStop(0.26, 'rgba(19, 16, 30, 0)');
        vFade.addColorStop(0.62, 'rgba(14, 14, 22, 0.15)');
        vFade.addColorStop(1, 'rgba(14, 14, 22, 0.98)');
        ctx.fillStyle = vFade;
        ctx.fillRect(bx, by, bw, bh);

        // Degradado lateral (izquierda y derecha)
        const lFade = ctx.createLinearGradient(bx, 0, bx + bw, 0);
        lFade.addColorStop(0, 'rgba(18, 15, 28, 0.95)');
        lFade.addColorStop(0.18, 'rgba(18, 15, 28, 0)');
        lFade.addColorStop(0.82, 'rgba(18, 15, 28, 0)');
        lFade.addColorStop(1, 'rgba(18, 15, 28, 0.95)');
        ctx.fillStyle = lFade;
        ctx.fillRect(bx, by, bw, bh);
        ctx.restore();
    }

    ctx.fillStyle = '#38bdf8';
    ctx.font = 'bold 20px system-ui, -apple-system, sans-serif';
    ctx.fillText('ARTISTA GANADOR #1', 82, by + bh - 62);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 46px system-ui, -apple-system, sans-serif';
    ctx.fillText(fitCanvasText(ctx, topArtist?.name || '—', 520), 82, by + bh - 14);

    // Pill streams derecha
    const streamsBadgeText = `${formatNumber(topArtist?.plays || 0)} streams`;
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    const sbW = ctx.measureText(streamsBadgeText).width + 36;
    drawRoundedRectPath(ctx, bx + bw - sbW - 12, by + bh - 54, sbW, 40, 20);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fill();
    ctx.fillStyle = '#7dd3fc';
    ctx.textAlign = 'center';
    ctx.fillText(streamsBadgeText, bx + bw - sbW / 2 - 12, by + bh - 27);
    ctx.textAlign = 'left';

    // 4. Caja de estadísticas (Streams / Horas / Mes Pico)
    const sy = 478, sh = 128;
    drawRoundedRectPath(ctx, 68, sy, 764, sh, 24);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.055)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.09)';
    ctx.lineWidth = 2;
    ctx.stroke();

    const cols = [
        { val: formatNumber(data.totalStreams), lbl: 'Streams', color: '#ffffff', cx: 195 },
        { val: `${formatNumber(data.totalHours)}h`, lbl: 'Horas', color: '#ffffff', cx: 450 },
        { val: data.peakMonthName.slice(0, 3), lbl: 'Mes Pico', color: '#38bdf8', cx: 705 }
    ];
    ctx.textAlign = 'center';
    cols.forEach(c => {
        ctx.fillStyle = c.color;
        ctx.font = 'bold 40px system-ui, -apple-system, sans-serif';
        ctx.fillText(c.val, c.cx, sy + 64);
        ctx.fillStyle = '#9ca3af';
        ctx.font = '22px system-ui, -apple-system, sans-serif';
        ctx.fillText(c.lbl, c.cx, sy + 100);
    });
    ctx.textAlign = 'left';

    // 5. Dos columnas: Izquierda TOP 5 CANCIONES | Derecha TOP 5 ARTISTAS
    const ly = 668;
    ctx.fillStyle = '#f59e0b';
    ctx.font = 'bold 22px system-ui, -apple-system, sans-serif';
    ctx.fillText('TOP 5 CANCIONES', 74, ly);
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('TOP 5 ARTISTAS', 474, ly);

    data.tracks.forEach((tr, i) => {
        const y = ly + 52 + i * 58;
        ctx.fillStyle = '#f59e0b';
        ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
        ctx.fillText(`${i + 1}`, 74, y);
        ctx.fillStyle = '#ffffff';
        ctx.font = '27px system-ui, -apple-system, sans-serif';
        ctx.fillText(fitCanvasText(ctx, tr.name, 330), 108, y);
    });

    data.artists.forEach((ar, i) => {
        const y = ly + 52 + i * 58;
        ctx.fillStyle = '#38bdf8';
        ctx.font = 'bold 28px system-ui, -apple-system, sans-serif';
        ctx.fillText(`${i + 1}`, 474, y);
        ctx.fillStyle = '#ffffff';
        ctx.font = '27px system-ui, -apple-system, sans-serif';
        ctx.fillText(fitCanvasText(ctx, ar.name, 330), 508, y);
    });

    // 6. Fila inferior centrada: 5 portadas pequeñas de álbumes (solo portada)
    const size = 86;
    const gap = 18;
    const totalW = albumImgs.length * size + Math.max(0, albumImgs.length - 1) * gap;
    const startX = (900 - totalW) / 2;
    const ay = 1020;

    albumImgs.forEach((img, i) => {
        const ax = startX + i * (size + gap);
        ctx.save();
        drawRoundedRectPath(ctx, ax, ay, size, size, 16);
        ctx.clip();
        if (img) {
            ctx.drawImage(img, ax, ay, size, size);
        } else {
            ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
            ctx.fillRect(ax, ay, size, size);
        }
        ctx.restore();
    });

    const link = document.createElement('a');
    link.download = `TuneTracker-Wrapped-${data.year}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
}

async function shareWrappedSummary() {
    const data = annualWrappedState.data;
    if (!data) return;
    const text = `🎧 Mi TuneTracker Wrapped ${data.year}:\n• ${formatNumber(data.totalStreams)} streams (${formatNumber(data.totalHours)}h)\n• Artista #1: ${data.artists[0]?.name || '—'}\n• Álbum #1: ${data.albums[0]?.name || '—'}\n• Canción #1: ${data.tracks[0]?.name || '—'}\n• Mes Pico: ${data.peakMonthName}`;
    if (navigator.share) {
        try {
            await navigator.share({ title: `TuneTracker Wrapped ${data.year}`, text });
            return;
        } catch (e) {}
    }
    try {
        await navigator.clipboard.writeText(text);
        showToast('Resumen copiado al portapapeles', 'success');
    } catch (e) {}
}

document.addEventListener('keydown', (e) => {
    const dialog = document.getElementById('annualWrappedDialog');
    if (!dialog || !dialog.open) return;
    if (e.key === 'ArrowRight') nextWrappedSlide();
    else if (e.key === 'ArrowLeft') prevWrappedSlide();
});

window.openAnnualWrapped = openAnnualWrapped;
window.goToWrappedSlide = goToWrappedSlide;
window.nextWrappedSlide = nextWrappedSlide;
window.prevWrappedSlide = prevWrappedSlide;
window.downloadWrappedShareCard = downloadWrappedShareCard;
window.shareWrappedSummary = shareWrappedSummary;


// ----------------------------------------------------
// RESOLUCIÓN INTELIGENTE DE PISTAS & FUZZY MATCHING
// ----------------------------------------------------
function resolveCanonicalTrack(inputName, inputArtist, db) {
    const targetName = (inputName || '').trim();
    const targetArtist = (inputArtist || '').trim();
    if (!targetName) return { name: targetName, artist: targetArtist };

    const normN = normalizeKey(targetName);
    const normA = normalizeKey(targetArtist);

    // 1. Coincidencia directa por clave lowercase en tracksLookup
    if (db && db.tracksLookup) {
        const exact = db.tracksLookup[`${targetName.toLowerCase()}:::${targetArtist.toLowerCase()}`];
        if (exact) return { name: exact.name, artist: exact.artist };
    }

    // 2. Coincidencia normalizada
    if (db && db.tracksLookup) {
        const foundNorm = Object.values(db.tracksLookup).find(t => {
            const tN = normalizeKey(t.name);
            const tA = normalizeKey(t.artist || '');
            if (tN === normN) {
                if (!normA || tA === normA || tA.includes(normA) || normA.includes(tA)) return true;
            }
            return false;
        });
        if (foundNorm) return { name: foundNorm.name, artist: foundNorm.artist };
    }

    // 3. Coincidencia en Tidal Estimates
    if (tidalEstimates && tidalEstimates.tracks) {
        const foundTidal = Object.values(tidalEstimates.tracks).find(t => {
            const tN = normalizeKey(t.name);
            const tA = normalizeKey(t.artist || '');
            return (tN === normN || tN.includes(normN) || normN.includes(tN)) && (!normA || tA === normA || tA.includes(normA) || normA.includes(tA));
        });
        if (foundTidal) return { name: foundTidal.name, artist: foundTidal.artist };
    }

    // 4. Fuzzy / Omisión de palabras menores (ej: "bury with my screams" -> "Bury Me With My Screams")
    const words = targetName.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter(w => w.length > 2);
    if (words.length >= 2) {
        if (db && db.tracksLookup) {
            const candidate = Object.values(db.tracksLookup).find(t => {
                const tWords = t.name.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/);
                const allWords = words.every(w => tWords.includes(w));
                if (allWords) {
                    if (!normA || normalizeKey(t.artist || '').includes(normA) || normA.includes(normalizeKey(t.artist || ''))) {
                        return true;
                    }
                }
                return false;
            });
            if (candidate) return { name: candidate.name, artist: candidate.artist };
        }
        if (tidalEstimates && tidalEstimates.tracks) {
            const candidate = Object.values(tidalEstimates.tracks).find(t => {
                const tWords = t.name.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/);
                const allWords = words.every(w => tWords.includes(w));
                if (allWords) {
                    if (!normA || normalizeKey(t.artist || '').includes(normA) || normA.includes(normalizeKey(t.artist || ''))) {
                        return true;
                    }
                }
                return false;
            });
            if (candidate) return { name: candidate.name, artist: candidate.artist };
        }
    }

    return { name: targetName, artist: targetArtist };
}
window.resolveCanonicalTrack = resolveCanonicalTrack;

// ----------------------------------------------------
// MODAL DE AJUSTE MANUAL DE STREAMS (TIDAL / PERSONALIZADO)
// ----------------------------------------------------
let currentAdjustingItem = null;

async function openStreamAdjustmentModal(type, name, artist) {
    const activeDb = await getActiveDatabase();
    await loadTidalEstimates();

    if (type === 'track') {
        const resolved = resolveCanonicalTrack(name, artist, activeDb);
        name = resolved.name;
        if (!artist && resolved.artist) artist = resolved.artist;
    }

    const normN = normalizeKey(name);
    const normA = normalizeKey(artist || '');

    let basePlays = 0;
    let albumName = '';
    if (type === 'track') {
        const lowerKey = `${(name||'').trim().toLowerCase()}:::${(artist||'').trim().toLowerCase()}`;
        const trk = activeDb?.tracksLookup?.[lowerKey] || Object.entries(activeDb?.tracksLookup || {}).find(([k]) => {
            const [kN, kA] = k.split(':::');
            const nK = normalizeKey(kN);
            const aK = normalizeKey(kA);
            if (!nK || !normN) return false;
            const matchArt = !normA || aK === normA || aK.includes(normA) || normA.includes(aK);
            const matchName = nK === normN || nK.startsWith(normN) || normN.startsWith(nK);
            return matchArt && matchName;
        })?.[1];
        if (trk) {
            basePlays = trk.plays || 0;
            albumName = trk.album || '';
        }
    } else if (type === 'artist') {
        const art = activeDb?.artistsLookup?.[normN] || activeDb?.artistsLookup?.[normA];
        if (art) {
            basePlays = art.plays || 0;
        }
    }

    let currentAddedPlays = 0;
    let cur2025 = 0;
    let cur2026 = 0;
    if (type === 'track') {
        const tEntry = tidalEstimates?.tracks?.[normN + ':::' + normA] || tidalEstimates?.tracks?.[normN + ':::'] || Object.entries(tidalEstimates?.tracks || {}).find(([k]) => k.startsWith(normN + ':::'))?.[1];
        if (tEntry) {
            currentAddedPlays = tEntry.plays || 0;
            cur2025 = tEntry.years?.['2025'] || 0;
            cur2026 = tEntry.years?.['2026'] || 0;
            if (!albumName && tEntry.album) albumName = tEntry.album;
        }
    } else if (type === 'artist') {
        const artKey = Object.keys(tidalEstimates?.artists || {}).find(k => normalizeKey(k) === normN || normalizeKey(k).includes(normN) || normN.includes(normalizeKey(k)));
        if (artKey && tidalEstimates?.artists[artKey]) {
            const aEntry = tidalEstimates.artists[artKey];
            currentAddedPlays = aEntry.plays || 0;
            cur2025 = aEntry.years?.['2025'] || 0;
            cur2026 = aEntry.years?.['2026'] || 0;
        }
    }

    if (currentAddedPlays > 0 && cur2025 === 0 && cur2026 === 0) {
        cur2025 = Math.round(currentAddedPlays * 0.35);
        cur2026 = currentAddedPlays - cur2025;
    }

    const isOverridden = hasCustomStreamOverride(type, name, artist);
    const totalPlays = basePlays + currentAddedPlays;

    currentAdjustingItem = {
        type,
        name,
        artist,
        album: albumName,
        basePlays,
        currentAddedPlays,
        totalPlays,
        cur2025,
        cur2026,
        isOverridden
    };

    const titleEl = document.getElementById('adjust-stream-title');
    const subtitleEl = document.getElementById('adjust-stream-subtitle');
    const badgeType = document.getElementById('adjust-stream-badge-type');
    const baseDisplay = document.getElementById('adjust-base-plays-display');
    const addedBadge = document.getElementById('adjust-added-badge-display');
    const totalBadge = document.getElementById('adjust-total-badge-display');
    const addedInput = document.getElementById('adjust-added-input');
    const totalInput = document.getElementById('adjust-total-input');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');
    const btnReset = document.getElementById('btn-adjust-reset-default');
    const statusNotice = document.getElementById('adjust-status-notice');

    if (titleEl) titleEl.textContent = name;
    if (subtitleEl) subtitleEl.textContent = artist || (type === 'artist' ? 'Artista' : '');
    if (badgeType) badgeType.textContent = type === 'track' ? 'Canción' : 'Artista';
    if (baseDisplay) baseDisplay.textContent = formatNumber(basePlays);
    if (addedBadge) addedBadge.textContent = '+' + formatNumber(currentAddedPlays);
    if (totalBadge) totalBadge.textContent = formatNumber(totalPlays);
    if (addedInput) addedInput.value = currentAddedPlays;
    if (totalInput) totalInput.value = totalPlays;
    if (y25Input) y25Input.value = cur2025;
    if (y26Input) y26Input.value = cur2026;
    const overrides = getCustomStreamOverrides();
    let isCustomSplit = false;
    if (type === 'track') {
        const key = `${normN}:::${normA}`;
        if (overrides.tracks?.[key]?.years) isCustomSplit = true;
    } else if (type === 'artist') {
        const key = normN;
        if (overrides.artists?.[key]?.years) isCustomSplit = true;
    }
    if (currentAddedPlays > 0 && cur2025 !== Math.round(currentAddedPlays * 0.35)) {
        isCustomSplit = true;
    }

    if (autoSplitCheck) autoSplitCheck.checked = !isCustomSplit;
    if (y25Input) y25Input.disabled = !isCustomSplit;
    if (y26Input) y26Input.disabled = !isCustomSplit;

    if (btnReset) {
        btnReset.style.display = isOverridden ? 'inline-flex' : 'none';
    }

    if (statusNotice) {
        if (isOverridden) {
            statusNotice.className = 'badge bg-warning bg-opacity-20 text-warning border border-warning border-opacity-30 p-1 px-2';
            statusNotice.innerHTML = '<i class="fa-solid fa-pen me-1"></i>Personalizado';
        } else if (currentAddedPlays > 0) {
            statusNotice.className = 'badge bg-info bg-opacity-20 text-info border border-info border-opacity-30 p-1 px-2';
            statusNotice.innerHTML = '<i class="fa-solid fa-water me-1"></i>Estimado Tidal';
        } else {
            statusNotice.className = 'badge bg-secondary bg-opacity-20 text-secondary border border-secondary border-opacity-30 p-1 px-2';
            statusNotice.innerHTML = '<i class="fa-solid fa-circle-info me-1"></i>Sin añadir';
        }
    }

    const modalEl = document.getElementById('streamAdjustmentModal');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
}
window.openStreamAdjustmentModal = openStreamAdjustmentModal;

function onAdjustAddedInputChanged() {
    if (!currentAdjustingItem) return;
    const addedInput = document.getElementById('adjust-added-input');
    const totalInput = document.getElementById('adjust-total-input');
    const addedBadge = document.getElementById('adjust-added-badge-display');
    const totalBadge = document.getElementById('adjust-total-badge-display');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');

    const added = Math.max(0, parseInt(addedInput?.value, 10) || 0);
    const base = currentAdjustingItem.basePlays || 0;
    const total = base + added;
    if (totalInput) totalInput.value = total;
    if (addedBadge) addedBadge.textContent = '+' + formatNumber(added);
    if (totalBadge) totalBadge.textContent = formatNumber(total);

    if (autoSplitCheck && autoSplitCheck.checked) {
        const y25 = Math.round(added * 0.35);
        const y26 = added - y25;
        if (y25Input) y25Input.value = y25;
        if (y26Input) y26Input.value = y26;
    }
}
window.onAdjustAddedInputChanged = onAdjustAddedInputChanged;

function onAdjustTotalInputChanged() {
    if (!currentAdjustingItem) return;
    const addedInput = document.getElementById('adjust-added-input');
    const totalInput = document.getElementById('adjust-total-input');
    const addedBadge = document.getElementById('adjust-added-badge-display');
    const totalBadge = document.getElementById('adjust-total-badge-display');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');

    const total = Math.max(0, parseInt(totalInput?.value, 10) || 0);
    const base = currentAdjustingItem.basePlays || 0;
    const added = Math.max(0, total - base);
    if (addedInput) addedInput.value = added;
    if (addedBadge) addedBadge.textContent = '+' + formatNumber(added);
    if (totalBadge) totalBadge.textContent = formatNumber(total);

    if (autoSplitCheck && autoSplitCheck.checked) {
        const y25 = Math.round(added * 0.35);
        const y26 = added - y25;
        if (y25Input) y25Input.value = y25;
        if (y26Input) y26Input.value = y26;
    }
}
window.onAdjustTotalInputChanged = onAdjustTotalInputChanged;

function onAdjustYearsInputChanged() {
    if (!currentAdjustingItem) return;
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');
    if (autoSplitCheck && autoSplitCheck.checked) {
        autoSplitCheck.checked = false;
    }
    const addedInput = document.getElementById('adjust-added-input');
    const totalInput = document.getElementById('adjust-total-input');
    const addedBadge = document.getElementById('adjust-added-badge-display');
    const totalBadge = document.getElementById('adjust-total-badge-display');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');

    const y25 = Math.max(0, parseInt(y25Input?.value, 10) || 0);
    const y26 = Math.max(0, parseInt(y26Input?.value, 10) || 0);
    const added = y25 + y26;
    const base = currentAdjustingItem.basePlays || 0;
    const total = base + added;

    if (addedInput) addedInput.value = added;
    if (totalInput) totalInput.value = total;
    if (addedBadge) addedBadge.textContent = '+' + formatNumber(added);
    if (totalBadge) totalBadge.textContent = formatNumber(total);
}
window.onAdjustYearsInputChanged = onAdjustYearsInputChanged;

function toggleAutoSplitDistribution() {
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');
    const isAuto = autoSplitCheck?.checked ?? true;
    if (y25Input) y25Input.disabled = isAuto;
    if (y26Input) y26Input.disabled = isAuto;
    if (isAuto) onAdjustAddedInputChanged();
}
window.toggleAutoSplitDistribution = toggleAutoSplitDistribution;

async function handleSaveStreamAdjustment() {
    if (!currentAdjustingItem) return;
    const addedInput = document.getElementById('adjust-added-input');
    const y25Input = document.getElementById('adjust-year-2025-input');
    const y26Input = document.getElementById('adjust-year-2026-input');
    const autoSplitCheck = document.getElementById('adjust-auto-split-check');

    let y25 = Math.max(0, parseInt(y25Input?.value, 10) || 0);
    let y26 = Math.max(0, parseInt(y26Input?.value, 10) || 0);
    let added = Math.max(0, parseInt(addedInput?.value, 10) || 0);

    if (autoSplitCheck && autoSplitCheck.checked) {
        y25 = Math.round(added * 0.35);
        y26 = added - y25;
    } else {
        // En modo manual / personalizado, los años definen el total exacto
        added = y25 + y26;
    }

    const { type, name, artist } = currentAdjustingItem;
    setCustomStreamOverride(type, name, artist, added, y25, y26);

    const modalEl = document.getElementById('streamAdjustmentModal');
    bootstrap.Modal.getInstance(modalEl)?.hide();

    const itemModalEl = document.getElementById('itemStatsModal');
    if (itemModalEl && itemModalEl.classList.contains('show')) {
        await showItemStats(type, name, artist, true);
    }
    const mgrModalEl = document.getElementById('streamManagerModal');
    if (mgrModalEl && mgrModalEl.classList.contains('show')) {
        renderStreamManagerList();
    }

    if (typeof updateStatStrip === 'function') updateStatStrip();
    loadStats();
    if (typeof showEngagementToast === 'function') {
        showEngagementToast('<i class="fa-solid fa-sliders text-info"></i>', 'Streams Actualizados', `${name}: ${formatNumber((currentAdjustingItem.basePlays || 0) + added)} streams totales`);
    }
}
window.handleSaveStreamAdjustment = handleSaveStreamAdjustment;

async function handleResetStreamAdjustment() {
    if (!currentAdjustingItem) return;
    const { type, name, artist } = currentAdjustingItem;
    removeCustomStreamOverride(type, name, artist);

    const modalEl = document.getElementById('streamAdjustmentModal');
    bootstrap.Modal.getInstance(modalEl)?.hide();

    const itemModalEl = document.getElementById('itemStatsModal');
    if (itemModalEl && itemModalEl.classList.contains('show')) {
        await showItemStats(type, name, artist, true);
    }
    const mgrModalEl = document.getElementById('streamManagerModal');
    if (mgrModalEl && mgrModalEl.classList.contains('show')) {
        renderStreamManagerList();
    }

    loadStats();
    if (typeof showEngagementToast === 'function') {
        showEngagementToast('<i class="fa-solid fa-rotate-left text-warning"></i>', 'Valor Restablecido', `Se restauró el valor predeterminado para ${name}`);
    }
}
window.handleResetStreamAdjustment = handleResetStreamAdjustment;

// ----------------------------------------------------
// GESTOR CENTRAL DE STREAMS (TIDAL / PERSONALIZADOS)
// ----------------------------------------------------
let currentStreamManagerFilter = 'all';
let currentStreamManagerQuery = '';

async function openStreamManagerModal() {
    await loadTidalEstimates();
    const modalEl = document.getElementById('streamManagerModal');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
    renderStreamManagerList(currentStreamManagerFilter, currentStreamManagerQuery);
}
window.openStreamManagerModal = openStreamManagerModal;

function setStreamManagerFilter(filter, btn) {
    currentStreamManagerFilter = filter;
    document.querySelectorAll('.stream-mgr-tab-btn').forEach(b => {
        b.classList.remove('active', 'btn-brand');
        b.classList.add('btn-outline-secondary', 'text-white');
    });
    if (btn) {
        btn.classList.add('active', 'btn-brand');
        btn.classList.remove('btn-outline-secondary', 'text-white');
    }
    renderStreamManagerList(currentStreamManagerFilter, currentStreamManagerQuery);
}
window.setStreamManagerFilter = setStreamManagerFilter;

function onStreamManagerSearch(q) {
    currentStreamManagerQuery = (q || '').trim().toLowerCase();
    renderStreamManagerList(currentStreamManagerFilter, currentStreamManagerQuery);
}
window.onStreamManagerSearch = onStreamManagerSearch;

async function renderStreamManagerList(filter = currentStreamManagerFilter, query = currentStreamManagerQuery) {
    const container = document.getElementById('stream-manager-items-list');
    if (!container) return;

    const activeDb = await getActiveDatabase();
    const overrides = getCustomStreamOverrides();
    const items = [];

    // Tracks in tidalEstimates
    if (tidalEstimates && tidalEstimates.tracks) {
        Object.entries(tidalEstimates.tracks).forEach(([k, t]) => {
            const isOvr = !!overrides.tracks?.[k];
            const normN = normalizeKey(t.name);
            const normA = normalizeKey(t.artist || '');
            const lowerKey = `${(t.name||'').trim().toLowerCase()}:::${(t.artist||'').trim().toLowerCase()}`;
            const baseTrack = activeDb?.tracksLookup?.[lowerKey] || Object.entries(activeDb?.tracksLookup || {}).find(([k]) => {
                const [kN, kA] = k.split(':::');
                const nK = normalizeKey(kN);
                const aK = normalizeKey(kA);
                if (!nK || !normN) return false;
                const matchArt = !normA || aK === normA || aK.includes(normA) || normA.includes(aK);
                const matchName = nK === normN || nK.startsWith(normN) || normN.startsWith(nK);
                return matchArt && matchName;
            })?.[1];
            const basePlays = baseTrack ? baseTrack.plays : 0;
            items.push({
                type: 'track',
                key: k,
                name: t.name,
                artist: t.artist || '',
                album: t.album || '',
                addedPlays: t.plays || 0,
                basePlays: basePlays,
                totalPlays: basePlays + (t.plays || 0),
                isOverridden: isOvr
            });
        });
    }

    // Artists in tidalEstimates
    if (tidalEstimates && tidalEstimates.artists) {
        Object.entries(tidalEstimates.artists).forEach(([artName, a]) => {
            const isOvr = !!overrides.artists?.[normalizeKey(artName)];
            const baseArt = activeDb?.artistsLookup?.[normalizeKey(artName)];
            const basePlays = baseArt ? baseArt.plays : 0;
            items.push({
                type: 'artist',
                key: normalizeKey(artName),
                name: artName,
                artist: '',
                album: '',
                addedPlays: a.plays || 0,
                basePlays: basePlays,
                totalPlays: basePlays + (a.plays || 0),
                isOverridden: isOvr
            });
        });
    }

    const countAll = document.getElementById('count-mgr-all');
    const countTracks = document.getElementById('count-mgr-tracks');
    const countArtists = document.getElementById('count-mgr-artists');
    const countCustom = document.getElementById('count-mgr-custom');

    if (countAll) countAll.textContent = items.length;
    if (countTracks) countTracks.textContent = items.filter(i => i.type === 'track').length;
    if (countArtists) countArtists.textContent = items.filter(i => i.type === 'artist').length;
    if (countCustom) countCustom.textContent = items.filter(i => i.isOverridden).length;

    let filtered = items;
    if (filter === 'tracks') filtered = filtered.filter(i => i.type === 'track');
    else if (filter === 'artists') filtered = filtered.filter(i => i.type === 'artist');
    else if (filter === 'custom') filtered = filtered.filter(i => i.isOverridden);

    if (query) {
        filtered = filtered.filter(i => 
            i.name.toLowerCase().includes(query) || 
            (i.artist && i.artist.toLowerCase().includes(query))
        );
    }

    filtered.sort((a, b) => b.totalPlays - a.totalPlays);

    if (filtered.length === 0) {
        container.innerHTML = `
            <div class="text-center text-secondary py-4">
                <i class="fa-solid fa-filter-circle-xmark fs-3 mb-2 opacity-50"></i>
                <p class="mb-0 small">No se encontraron pistas o artistas para este filtro.</p>
            </div>
        `;
        return;
    }

    container.innerHTML = filtered.map(item => `
        <div class="d-flex align-items-center justify-content-between p-2 rounded-3 border border-secondary border-opacity-15" style="background: rgba(255, 255, 255, 0.02); transition: background 0.15s ease;" onmouseover="this.style.backgroundColor='rgba(255,255,255,0.05)'" onmouseout="this.style.backgroundColor='rgba(255,255,255,0.02)'">
            <div class="d-flex align-items-center gap-2 overflow-hidden me-2">
                <div class="d-flex align-items-center justify-content-center rounded flex-shrink-0" style="width: 32px; height: 32px; background: rgba(168, 85, 247, 0.12); color: #c084fc;">
                    <i class="fa-solid ${item.type === 'track' ? 'fa-music' : 'fa-user-group'}"></i>
                </div>
                <div class="overflow-hidden">
                    <div class="d-flex align-items-center gap-1.5">
                        <span class="text-white fw-semibold text-truncate" style="font-size: 0.80rem;" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
                        ${item.isOverridden ? '<span class="badge bg-warning bg-opacity-20 text-warning border border-warning border-opacity-40" style="font-size: 0.58rem; padding: 1px 4px;">Editado</span>' : ''}
                    </div>
                    <small class="text-secondary text-truncate d-block" style="font-size: 0.70rem;">${escapeHtml(item.artist || (item.type === 'artist' ? 'Artista' : ''))}</small>
                </div>
            </div>
            <div class="d-flex align-items-center gap-2 flex-shrink-0">
                <div class="text-end" style="font-size: 0.72rem;">
                    <strong class="text-white d-block">${formatNumber(item.totalPlays)} reps</strong>
                    <span class="text-info" style="font-size: 0.65rem;">+${formatNumber(item.addedPlays)} añadidos</span>
                </div>
                <button type="button" class="btn btn-sm btn-outline-info rounded-pill px-2.5 py-1" style="font-size: 0.70rem;" onclick="openStreamAdjustmentModal('${item.type}', '${escapeJsStr(item.name)}', '${escapeJsStr(item.artist || '')}')" title="Modificar">
                    <i class="fa-solid fa-pen-to-square"></i>
                </button>
            </div>
        </div>
    `).join('');
}
window.renderStreamManagerList = renderStreamManagerList;

function exportStreamOverridesJson() {
    const overrides = getCustomStreamOverrides();
    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(overrides, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute("href", dataStr);
    downloadAnchor.setAttribute("download", `spotitracker_stream_ajustes_${new Date().toISOString().slice(0, 10)}.json`);
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
}
window.exportStreamOverridesJson = exportStreamOverridesJson;

function importStreamOverridesJson(fileInput) {
    const file = fileInput.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const parsed = JSON.parse(e.target.result);
            if (parsed && (parsed.tracks || parsed.artists)) {
                saveCustomStreamOverridesToStorage(parsed);
                applyCustomOverridesToTidal();
                renderStreamManagerList();
                loadStats();
                if (typeof showEngagementToast === 'function') {
                    showEngagementToast('<i class="fa-solid fa-check-circle text-success"></i>', 'Ajustes Importados', 'Tus streams personalizados se han restaurado con éxito.');
                }
            } else {
                alert('El archivo no contiene un formato de ajustes válido.');
            }
        } catch (err) {
            alert('Error al leer el archivo JSON: ' + err.message);
        }
        fileInput.value = '';
    };
    reader.readAsText(file);
}
window.importStreamOverridesJson = importStreamOverridesJson;

function resetAllStreamOverrides() {
    if (!confirm('¿Estás seguro de que deseas restablecer todos tus ajustes personalizados a los valores predeterminados?')) return;
    localStorage.removeItem('spoti_stream_overrides');
    applyCustomOverridesToTidal();
    renderStreamManagerList();
    loadStats();
    if (typeof showEngagementToast === 'function') {
        showEngagementToast('<i class="fa-solid fa-trash-can text-warning"></i>', 'Ajustes Limpiados', 'Se han restablecido todos los streams a los datos predeterminados.');
    }
}
window.resetAllStreamOverrides = resetAllStreamOverrides;

async function populateNewOverrideAutocomplete() {
    const datalist = document.getElementById('new-override-tracks-datalist');
    if (!datalist || datalist.dataset.loaded) return;
    try {
        const db = await getActiveDatabase();
        if (!db) return;
        const frag = document.createDocumentFragment();
        const seen = new Set();

        if (db.tracksLookup) {
            Object.values(db.tracksLookup).forEach(t => {
                const val = `${t.name} - ${t.artist}`;
                if (!seen.has(val.toLowerCase())) {
                    seen.add(val.toLowerCase());
                    const opt = document.createElement('option');
                    opt.value = t.name;
                    opt.label = `${t.artist} (${t.plays} streams)`;
                    frag.appendChild(opt);
                }
            });
        }
        if (tidalEstimates && tidalEstimates.tracks) {
            Object.values(tidalEstimates.tracks).forEach(t => {
                const val = `${t.name} - ${t.artist}`;
                if (!seen.has(val.toLowerCase())) {
                    seen.add(val.toLowerCase());
                    const opt = document.createElement('option');
                    opt.value = t.name;
                    opt.label = `${t.artist} (+${t.plays} Tidal)`;
                    frag.appendChild(opt);
                }
            });
        }
        datalist.appendChild(frag);
        datalist.dataset.loaded = 'true';
    } catch (_) {}
}

function onNewOverrideNameInput(val) {
    const artistInp = document.getElementById('new-override-artist');
    if (!artistInp || (artistInp.value || '').trim() !== '') return;
    const norm = normalizeKey(val);
    if (!norm) return;

    if (unifiedDb && unifiedDb.tracksLookup) {
        const found = Object.values(unifiedDb.tracksLookup).find(t => normalizeKey(t.name) === norm);
        if (found && found.artist) {
            artistInp.value = found.artist;
            return;
        }
    }
    if (tidalEstimates && tidalEstimates.tracks) {
        const found = Object.values(tidalEstimates.tracks).find(t => normalizeKey(t.name) === norm);
        if (found && found.artist) {
            artistInp.value = found.artist;
            return;
        }
    }
}
window.onNewOverrideNameInput = onNewOverrideNameInput;

function openNewStreamOverrideModal() {
    const modalEl = document.getElementById('newStreamOverrideModal');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    const nameInp = document.getElementById('new-override-name');
    const artistInp = document.getElementById('new-override-artist');
    const playsInp = document.getElementById('new-override-plays');
    const yearSel = document.getElementById('new-override-year');
    if (nameInp) nameInp.value = '';
    if (artistInp) artistInp.value = '';
    if (playsInp) playsInp.value = '';
    if (yearSel) yearSel.value = '2026';
    modal.show();
    populateNewOverrideAutocomplete();
}
window.openNewStreamOverrideModal = openNewStreamOverrideModal;

function onNewOverrideTypeChange(val) {
    const artistGroup = document.getElementById('new-override-artist-group');
    const nameLabel = document.getElementById('new-override-name-label');
    if (artistGroup) {
        artistGroup.style.display = val === 'artist' ? 'none' : 'block';
    }
    if (nameLabel) {
        nameLabel.textContent = val === 'artist' ? 'Nombre del Artista' : 'Nombre de la Canción';
    }
}
window.onNewOverrideTypeChange = onNewOverrideTypeChange;

async function handleCreateNewStreamOverrideSubmit() {
    const type = document.getElementById('new-override-type')?.value || 'track';
    let name = (document.getElementById('new-override-name')?.value || '').trim();
    let artist = (document.getElementById('new-override-artist')?.value || '').trim();
    const plays = parseInt(document.getElementById('new-override-plays')?.value, 10) || 0;
    const yearChoice = document.getElementById('new-override-year')?.value || '2026';

    if (!name) {
        alert('Por favor escribe el nombre de la canción o artista.');
        return;
    }

    const activeDb = await getActiveDatabase();
    if (type === 'track') {
        const resolved = resolveCanonicalTrack(name, artist, activeDb);
        name = resolved.name;
        if (!artist && resolved.artist) artist = resolved.artist;
    } else if (type === 'artist') {
        const normA = normalizeKey(name);
        const foundA = Object.keys(activeDb?.artistsLookup || {}).find(k => k === normA || k.includes(normA) || normA.includes(k));
        if (foundA && activeDb?.artistsLookup?.[foundA]) {
            name = activeDb.artistsLookup[foundA].name;
        }
    }

    const modalEl = document.getElementById('newStreamOverrideModal');
    bootstrap.Modal.getInstance(modalEl)?.hide();

    let y25 = 0;
    let y26 = plays;
    if (yearChoice === '2025') {
        y25 = plays;
        y26 = 0;
    } else if (yearChoice === 'split') {
        y25 = Math.round(plays * 0.35);
        y26 = plays - y25;
    } else {
        // Año 2026 (100% de streams)
        y25 = 0;
        y26 = plays;
    }

    if (plays > 0) {
        setCustomStreamOverride(type, name, artist, plays, y25, y26);
    }
    openStreamAdjustmentModal(type, name, artist);
}
window.handleCreateNewStreamOverrideSubmit = handleCreateNewStreamOverrideSubmit;


// ====================================================
// FASE 3: TORNEO MUNDIAL (BRACKET 16) & HIGHER OR LOWER
// ====================================================
let bracketState = {
    mode: 'tracks-overall',
    roundName: 'Octavos de Final',
    currentRoundItems: [],
    nextRoundItems: [],
    matchIndex: 0
};

async function openBracketModal() {
    const modalEl = document.getElementById('bracketModal');
    if (!modalEl) return;
    bootstrap.Modal.getOrCreateInstance(modalEl).show();
    await initBracketTournament(bracketState.mode || 'tracks-overall');
}
window.openBracketModal = openBracketModal;

async function initBracketTournament(mode = 'tracks-overall', btn = null) {
    bracketState.mode = mode;
    if (btn) {
        document.querySelectorAll('.bracket-mode-btn').forEach(b => {
            b.classList.remove('active', 'btn-brand');
            b.classList.add('btn-outline-secondary', 'text-white');
        });
        btn.classList.add('active', 'btn-brand');
        btn.classList.remove('btn-outline-secondary', 'text-white');
    }

    const db = await getActiveDatabase();
    const tidal = (isAppOwner() && (tidalEstimates || await loadTidalEstimates())) || null;
    let pool = [];

    if (mode === 'tracks-tidal' && tidal?.tracks && isAppOwner()) {
        pool = Object.values(tidal.tracks).map(t => {
            const lowerKey = `${(t.name||'').trim().toLowerCase()}:::${(t.artist||'').trim().toLowerCase()}`;
            const base = db?.tracksLookup?.[lowerKey]?.plays || 0;
            return {
                type: 'track',
                name: t.name,
                subtitle: t.artist || '',
                plays: base + (t.plays || 0)
            };
        });
    } else if (mode === 'artists') {
        const rawA = db?.yearlyTops?.overall?.artists || [];
        const mapA = new Map();
        rawA.forEach(a => mapA.set(normalizeKey(a.name), { type: 'artist', name: a.name, subtitle: 'Artista', plays: a.plays || 0 }));
        if (tidal?.artists && isAppOwner()) {
            Object.entries(tidal.artists).forEach(([name, obj]) => {
                const k = normalizeKey(name);
                if (mapA.has(k)) mapA.get(k).plays += (obj.plays || 0);
                else mapA.set(k, { type: 'artist', name, subtitle: 'Artista', plays: obj.plays || 0 });
            });
        }
        if (lastFmRecentDelta.length > 0) {
            lastFmRecentDelta.forEach(t => {
                const artName = t.artist ? (t.artist['#text'] || t.artist.name || '') : '';
                if (artName) {
                    const k = normalizeKey(artName);
                    if (mapA.has(k)) mapA.get(k).plays += 1;
                    else mapA.set(k, { type: 'artist', name: artName, subtitle: 'Artista', plays: 1 });
                }
            });
        }
        pool = Array.from(mapA.values());
    } else {
        const rawT = db?.yearlyTops?.overall?.tracks || [];
        const mapT = new Map();
        rawT.slice(0, 60).forEach(t => {
            const art = t.artist?.name || t.artist || '';
            const k = `${normalizeKey(t.name)}:::${normalizeKey(art)}`;
            mapT.set(k, { type: 'track', name: t.name, subtitle: art, plays: t.plays || 0 });
        });
        if (tidal?.tracks && isAppOwner()) {
            Object.values(tidal.tracks).forEach(t => {
                const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist || '')}`;
                if (mapT.has(k)) mapT.get(k).plays += (t.plays || 0);
                else mapT.set(k, { type: 'track', name: t.name, subtitle: t.artist || '', plays: t.plays || 0 });
            });
        }
        if (lastFmRecentDelta.length > 0) {
            lastFmRecentDelta.forEach(t => {
                const artName = t.artist ? (t.artist['#text'] || t.artist.name || '') : '';
                const k = `${normalizeKey(t.name)}:::${normalizeKey(artName)}`;
                if (mapT.has(k)) mapT.get(k).plays += 1;
                else mapT.set(k, { type: 'track', name: t.name, subtitle: artName, plays: 1 });
            });
        }
        pool = Array.from(mapT.values());
    }

    pool.sort((a, b) => b.plays - a.plays);
    const top24 = pool.slice(0, 24).sort(() => 0.5 - Math.random()).slice(0, 16);

    bracketState.currentRoundItems = top24;
    bracketState.nextRoundItems = [];
    bracketState.matchIndex = 0;
    renderBracketMatch();
}
window.initBracketTournament = initBracketTournament;

function renderBracketMatch() {
    const body = document.getElementById('bracket-arena-body');
    const badge = document.getElementById('bracket-round-badge');
    if (!body) return;

    const totalMatches = Math.floor(bracketState.currentRoundItems.length / 2);
    const roundTitle = totalMatches === 8 ? 'Octavos de Final' : (totalMatches === 4 ? 'Cuartos de Final' : (totalMatches === 2 ? 'Semifinal' : 'Gran Final'));

    if (bracketState.currentRoundItems.length === 1) {
        const champ = bracketState.currentRoundItems[0];
        if (badge) badge.textContent = '🏆 ¡Campeón Coronado!';
        const cKey = `${champ.type}::${normalizeKey(champ.name)}::${normalizeKey(champ.type === 'artist' ? '' : champ.subtitle)}`;
        const cImg = artCache[cKey] || FALLBACK_ART_SVG;
        if (typeof confetti === 'function') confetti({ particleCount: 90, spread: 80, origin: { y: 0.4 } });

        body.innerHTML = `
            <div class="text-center py-4 px-3 rounded-4" style="background: radial-gradient(circle at top, rgba(251, 191, 36, 0.22), rgba(20, 20, 24, 0.96) 70%); border: 1px solid rgba(251, 191, 36, 0.4);">
                <div class="mb-2"><i class="fa-solid fa-crown text-warning" style="font-size: 2.4rem;"></i></div>
                <div class="apple-eyebrow text-warning mb-1">CAMPEÓN ABSOLUTO DEL TORNEO</div>
                <div class="my-3">
                    <img id="bracket-champ-img" src="${cImg}" class="rounded-4 shadow-lg border border-2 border-warning" style="width: 120px; height: 120px; object-fit: cover;" onerror="safeImgError(this)">
                </div>
                <h4 class="fw-bold text-white mb-1">${escapeHtml(champ.name)}</h4>
                <div class="text-secondary mb-2">${escapeHtml(champ.subtitle)}</div>
                <span class="badge rounded-pill px-3 py-1.5 mb-3" style="background: rgba(251,191,36,0.2); color: #fbbf24; font-size: 0.80rem;">
                    <i class="fa-solid fa-headphones me-1"></i>${formatNumber(champ.plays)} reproducciones totales
                </span>
                <div class="d-flex justify-content-center gap-2 mt-2">
                    <button type="button" class="btn btn-sm btn-brand rounded-pill px-4 py-1.5 fw-semibold" onclick="initBracketTournament(bracketState.mode)">
                        <i class="fa-solid fa-rotate-right me-1"></i> Nuevo Torneo
                    </button>
                    <button type="button" class="btn btn-sm btn-outline-light rounded-pill px-3 py-1.5" onclick="showItemStats('${champ.type}', '${escapeJsStr(champ.name)}', '${escapeJsStr(champ.type === 'artist' ? '' : champ.subtitle)}')">
                        <i class="fa-solid fa-chart-simple me-1"></i> Ver Estadísticas
                    </button>
                </div>
            </div>
        `;
        if (!artCache[cKey]) resolveSpotifyArtwork(champ.name, champ.type === 'artist' ? '' : champ.subtitle, champ.type, 'bracket-champ-img');
        return;
    }

    if (badge) badge.textContent = `${roundTitle} (${bracketState.matchIndex + 1}/${totalMatches})`;

    const itemA = bracketState.currentRoundItems[bracketState.matchIndex * 2];
    const itemB = bracketState.currentRoundItems[bracketState.matchIndex * 2 + 1];
    if (!itemA || !itemB) return;

    const keyA = `${itemA.type}::${normalizeKey(itemA.name)}::${normalizeKey(itemA.type === 'artist' ? '' : itemA.subtitle)}`;
    const keyB = `${itemB.type}::${normalizeKey(itemB.name)}::${normalizeKey(itemB.type === 'artist' ? '' : itemB.subtitle)}`;
    const imgA = artCache[keyA] || FALLBACK_ART_SVG;
    const imgB = artCache[keyB] || FALLBACK_ART_SVG;

    body.innerHTML = `
        <div class="text-center mb-3">
            <small class="text-secondary">Haz clic en tu preferida para que avance a la siguiente ronda:</small>
        </div>
        <div class="row g-3 align-items-stretch">
            <div class="col-12 col-sm-5">
                <div class="apple-bento-card interactive h-100 text-center d-flex flex-column align-items-center justify-content-between p-4" style="cursor: pointer; border-color: rgba(191, 90, 242, 0.3);" onclick="pickBracketWinner(0)">
                    <img id="bracket-img-a" src="${imgA}" class="rounded-4 shadow mb-3 ${itemA.type === 'artist' ? 'rounded-circle' : ''}" style="width: 104px; height: 104px; object-fit: cover;" onerror="safeImgError(this)">
                    <div>
                        <div class="fw-bold text-white mb-1" style="font-size: 1rem;">${escapeHtml(itemA.name)}</div>
                        <div class="text-secondary small mb-2">${escapeHtml(itemA.subtitle)}</div>
                        <span class="badge-scrobble"><i class="fa-solid fa-headphones"></i>${formatNumber(itemA.plays)} streams</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-brand rounded-pill w-100 mt-3 py-1.5 fw-semibold">Elegir #1</button>
                </div>
            </div>
            <div class="col-12 col-sm-2 d-flex align-items-center justify-content-center">
                <div class="rounded-circle d-flex align-items-center justify-content-center fw-bold" style="width: 44px; height: 44px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14); color: #fbbf24;">VS</div>
            </div>
            <div class="col-12 col-sm-5">
                <div class="apple-bento-card interactive h-100 text-center d-flex flex-column align-items-center justify-content-between p-4" style="cursor: pointer; border-color: rgba(56, 189, 248, 0.3);" onclick="pickBracketWinner(1)">
                    <img id="bracket-img-b" src="${imgB}" class="rounded-4 shadow mb-3 ${itemB.type === 'artist' ? 'rounded-circle' : ''}" style="width: 104px; height: 104px; object-fit: cover;" onerror="safeImgError(this)">
                    <div>
                        <div class="fw-bold text-white mb-1" style="font-size: 1rem;">${escapeHtml(itemB.name)}</div>
                        <div class="text-secondary small mb-2">${escapeHtml(itemB.subtitle)}</div>
                        <span class="badge-scrobble"><i class="fa-solid fa-headphones"></i>${formatNumber(itemB.plays)} streams</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-outline-info rounded-pill w-100 mt-3 py-1.5 fw-semibold">Elegir #2</button>
                </div>
            </div>
        </div>
    `;

    if (!artCache[keyA]) resolveSpotifyArtwork(itemA.name, itemA.type === 'artist' ? '' : itemA.subtitle, itemA.type, 'bracket-img-a');
    if (!artCache[keyB]) resolveSpotifyArtwork(itemB.name, itemB.type === 'artist' ? '' : itemB.subtitle, itemB.type, 'bracket-img-b');
}

function pickBracketWinner(choiceIdx) {
    const winner = bracketState.currentRoundItems[bracketState.matchIndex * 2 + choiceIdx];
    if (!winner) return;
    bracketState.nextRoundItems.push(winner);
    bracketState.matchIndex++;

    const totalMatches = Math.floor(bracketState.currentRoundItems.length / 2);
    if (bracketState.matchIndex >= totalMatches) {
        bracketState.currentRoundItems = bracketState.nextRoundItems;
        bracketState.nextRoundItems = [];
        bracketState.matchIndex = 0;
    }
    renderBracketMatch();
}
window.pickBracketWinner = pickBracketWinner;

// ---------- Minijuego: Higher or Lower ----------
const HL_BEST_KEY = 'spoti_hl_best_score';
let hlState = {
    pool: [],
    itemA: null,
    itemB: null,
    streak: 0,
    best: parseInt(localStorage.getItem(HL_BEST_KEY) || '0', 10) || 0,
    locked: false
};

async function openHigherLowerModal() {
    const modalEl = document.getElementById('higherLowerModal');
    if (!modalEl) return;
    bootstrap.Modal.getOrCreateInstance(modalEl).show();

    const db = await getActiveDatabase();
    const tidal = (isAppOwner() && (tidalEstimates || await loadTidalEstimates())) || null;
    const mapT = new Map();

    (db?.yearlyTops?.overall?.tracks || []).slice(0, 120).forEach(t => {
        const art = t.artist?.name || t.artist || '';
        const k = `${normalizeKey(t.name)}:::${normalizeKey(art)}`;
        mapT.set(k, { type: 'track', name: t.name, subtitle: art, plays: t.plays || 0 });
    });
    if (tidal?.tracks && isAppOwner()) {
        Object.values(tidal.tracks).forEach(t => {
            const k = `${normalizeKey(t.name)}:::${normalizeKey(t.artist || '')}`;
            if (mapT.has(k)) mapT.get(k).plays += (t.plays || 0);
            else mapT.set(k, { type: 'track', name: t.name, subtitle: t.artist || '', plays: t.plays || 0 });
        });
    }
    if (lastFmRecentDelta.length > 0) {
        lastFmRecentDelta.forEach(t => {
            const artName = t.artist ? (t.artist['#text'] || t.artist.name || '') : '';
            const k = `${normalizeKey(t.name)}:::${normalizeKey(artName)}`;
            if (mapT.has(k)) mapT.get(k).plays += 1;
            else mapT.set(k, { type: 'track', name: t.name, subtitle: artName, plays: 1 });
        });
    }

    hlState.pool = Array.from(mapT.values()).filter(x => x.plays >= 15);
    hlState.streak = 0;
    hlState.locked = false;
    updateHlScoreBadges();

    const shuffled = [...hlState.pool].sort(() => 0.5 - Math.random());
    hlState.itemA = shuffled[0];
    hlState.itemB = shuffled.find(x => x.name !== hlState.itemA.name && x.plays !== hlState.itemA.plays) || shuffled[1];
    renderHigherLowerArena();
}
window.openHigherLowerModal = openHigherLowerModal;

function updateHlScoreBadges() {
    const curEl = document.getElementById('hl-current-streak');
    const bestEl = document.getElementById('hl-best-streak');
    if (curEl) curEl.textContent = hlState.streak;
    if (bestEl) bestEl.textContent = hlState.best;
}

function renderHigherLowerArena(revealedResult = null) {
    const body = document.getElementById('higher-lower-body');
    if (!body || !hlState.itemA || !hlState.itemB) return;

    const a = hlState.itemA;
    const b = hlState.itemB;
    const keyA = `track::${normalizeKey(a.name)}::${normalizeKey(a.subtitle)}`;
    const keyB = `track::${normalizeKey(b.name)}::${normalizeKey(b.subtitle)}`;
    const imgA = artCache[keyA] || FALLBACK_ART_SVG;
    const imgB = artCache[keyB] || FALLBACK_ART_SVG;

    body.innerHTML = `
        <div class="row g-3 align-items-stretch">
            <div class="col-12 col-sm-5">
                <div class="apple-bento-card h-100 text-center d-flex flex-column align-items-center justify-content-center p-4">
                    <img id="hl-img-a" src="${imgA}" class="rounded-4 shadow mb-3" style="width: 96px; height: 96px; object-fit: cover;" onerror="safeImgError(this)">
                    <div class="fw-bold text-white mb-0.5" style="font-size: 0.98rem;">${escapeHtml(a.name)}</div>
                    <div class="text-secondary small mb-3">${escapeHtml(a.subtitle)}</div>
                    <div class="apple-violet-gradient display-6 mb-0" style="font-size: 2rem;">${formatNumber(a.plays)}</div>
                    <small class="text-secondary text-uppercase" style="font-size: 0.65rem; letter-spacing: 0.08em;">streams registrados</small>
                </div>
            </div>
            <div class="col-12 col-sm-2 d-flex align-items-center justify-content-center">
                <div class="rounded-circle d-flex align-items-center justify-content-center fw-bold" style="width: 44px; height: 44px; background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.14); color: #38bdf8;">VS</div>
            </div>
            <div class="col-12 col-sm-5">
                <div class="apple-bento-card h-100 text-center d-flex flex-column align-items-center justify-content-center p-4" style="border-color: rgba(56, 189, 248, 0.35);">
                    <img id="hl-img-b" src="${imgB}" class="rounded-4 shadow mb-3" style="width: 96px; height: 96px; object-fit: cover;" onerror="safeImgError(this)">
                    <div class="fw-bold text-white mb-0.5" style="font-size: 0.98rem;">${escapeHtml(b.name)}</div>
                    <div class="text-secondary small mb-3">${escapeHtml(b.subtitle)}</div>
                    ${revealedResult === null ? `
                        <div class="d-flex flex-column gap-2 w-100 mt-1">
                            <button type="button" class="btn btn-sm btn-brand rounded-pill py-2 fw-semibold" onclick="guessHigherLower('higher')">
                                <i class="fa-solid fa-arrow-trend-up me-1.5"></i> MÁS streams que ${formatNumber(a.plays)}
                            </button>
                            <button type="button" class="btn btn-sm btn-outline-info rounded-pill py-2 fw-semibold" onclick="guessHigherLower('lower')">
                                <i class="fa-solid fa-arrow-trend-down me-1.5"></i> MENOS streams que ${formatNumber(a.plays)}
                            </button>
                        </div>
                    ` : `
                        <div class="display-6 fw-bold ${revealedResult ? 'text-success' : 'text-danger'} mb-1" style="font-size: 2rem;">${formatNumber(b.plays)}</div>
                        <div class="badge rounded-pill ${revealedResult ? 'bg-success' : 'bg-danger'} px-3 py-1 mb-2">
                            ${revealedResult ? '¡Correcto! 🔥' : '¡Fallaste! 💥'}
                        </div>
                        ${!revealedResult ? `
                            <button type="button" class="btn btn-sm btn-brand rounded-pill px-4 py-1.5 mt-1 fw-semibold" onclick="openHigherLowerModal()">
                                <i class="fa-solid fa-rotate-right me-1"></i> Jugar de nuevo
                            </button>
                        ` : ''}
                    `}
                </div>
            </div>
        </div>
    `;

    if (!artCache[keyA]) resolveSpotifyArtwork(a.name, a.subtitle, 'track', 'hl-img-a');
    if (!artCache[keyB]) resolveSpotifyArtwork(b.name, b.subtitle, 'track', 'hl-img-b');
}

function guessHigherLower(choice) {
    if (hlState.locked || !hlState.itemA || !hlState.itemB) return;
    hlState.locked = true;

    const aPlays = hlState.itemA.plays;
    const bPlays = hlState.itemB.plays;
    const isCorrect = (choice === 'higher' && bPlays >= aPlays) || (choice === 'lower' && bPlays <= aPlays);

    if (isCorrect) {
        hlState.streak++;
        if (hlState.streak > hlState.best) {
            hlState.best = hlState.streak;
            try { localStorage.setItem(HL_BEST_KEY, String(hlState.best)); } catch (e) {}
        }
        updateHlScoreBadges();
        renderHigherLowerArena(true);

        setTimeout(() => {
            hlState.itemA = hlState.itemB;
            const candidates = hlState.pool.filter(x => x.name !== hlState.itemA.name && x.plays !== hlState.itemA.plays);
            hlState.itemB = candidates[Math.floor(Math.random() * candidates.length)];
            hlState.locked = false;
            renderHigherLowerArena(null);
        }, 1150);
    } else {
        renderHigherLowerArena(false);
    }
}
window.guessHigherLower = guessHigherLower;
