const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const live = require('../public/live-scrobble');

// ============================================================================
// 1. State Machine Tests (public/live-scrobble.js)
// ============================================================================

test('Natural track completion transitions to next track and emits scrobble with accurate end time', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:00:00.000Z');

    // Poll 1: Track A at 2:55 / 3:00 (175s / 180s)
    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Track A',
        artist_name: 'Artist A',
        album_name: 'Album A',
        duration_ms: 180000,
        progress_ms: 175000,
        last_played_at: '2026-12-02T17:55:00.000Z'
    }, t0);
    assert.equal(res.scrobbleToRecord, null);
    assert.equal(res.finishedUtsChanged, false);
    state = res.nextState;

    // Poll 2 (10s later): Track B at 0:05
    const t1 = t0 + 10000;
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Track B',
        artist_name: 'Artist B',
        album_name: 'Album B',
        duration_ms: 200000,
        progress_ms: 5000,
        last_played_at: '2026-12-02T17:55:00.000Z'
    }, t1);

    assert.ok(res.scrobbleToRecord, 'Expected scrobble for finished Track A');
    assert.equal(res.scrobbleToRecord.track_name, 'Track A');
    // Track A had 5s remaining at t0 -> ended at t0 + 5000ms
    assert.equal(res.scrobbleToRecord.played_at, '2026-12-02T18:00:05.000Z');
});

test('Skip at 75% emits scrobble immediately on next poll', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:10:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Song 75',
        artist_name: 'Band',
        duration_ms: 200000,
        progress_ms: 150000, // 75%
        last_played_at: '2026-12-02T18:05:00.000Z'
    }, t0);
    state = res.nextState;

    // 10s later user already skipped to next song (at 3s)
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Next Song',
        artist_name: 'Other',
        duration_ms: 180000,
        progress_ms: 3000,
        last_played_at: '2026-12-02T18:05:00.000Z' // Spotify hasn't updated recently-played yet
    }, t0 + 10000);

    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.track_name, 'Song 75');
    assert.equal(res.scrobbleToRecord.played_at, '2026-12-02T18:10:07.000Z');
});

test('Skip right after 30s threshold between 15s polls is NOT missed (regression for 10s cap bug)', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:20:00.000Z');

    // Poll 1: at 19s
    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Threshold Track',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 19000
    }, t0);
    state = res.nextState;

    // Poll 2 (15s later): played 14s more (reached 33s >= 30s) then skipped; new song at 1s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Track Two',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 1000
    }, t0 + 15000);

    assert.ok(res.scrobbleToRecord, 'Expected 19s + 14s = 33s >= 30s to scrobble');
    assert.equal(res.scrobbleToRecord.track_name, 'Threshold Track');
});

test('Skip BEFORE 30s does NOT scrobble and requests delayed sync check', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:25:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Quick Skip',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 18000
    }, t0);
    state = res.nextState;

    // 15s later, skipped at 25s (7s after poll), Track Two already at 8s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Track Two',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 8000
    }, t0 + 15000);

    assert.equal(res.scrobbleToRecord, null);
    assert.equal(res.shouldDelayedSync, true);
});

test('Pausing a track >=30s does NOT scrobble on pause and does NOT double-scrobble on resume+finish', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:30:00.000Z');

    // Poll 1: playing at 45s
    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Pause Test',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 45000,
        last_played_at: '2026-12-02T18:25:00.000Z'
    }, t0);
    state = res.nextState;

    // Poll 2: paused at 50s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: false,
        isPaused: true,
        source: 'currently-playing',
        track_name: 'Pause Test',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 50000,
        played_at: null,
        last_played_at: '2026-12-02T18:25:00.000Z'
    }, t0 + 10000);
    assert.equal(res.scrobbleToRecord, null, 'Must not scrobble on pause');
    assert.equal(res.finishedUtsChanged, false, 'Must not trigger refresh while paused');
    state = res.nextState;

    // Poll 3: still paused at 50s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: false,
        isPaused: true,
        source: 'currently-playing',
        track_name: 'Pause Test',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 50000,
        played_at: null,
        last_played_at: '2026-12-02T18:25:00.000Z'
    }, t0 + 20000);
    assert.equal(res.scrobbleToRecord, null);
    assert.equal(res.finishedUtsChanged, false);
    state = res.nextState;

    // Poll 4: resumed and progressed to 60s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Pause Test',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 60000,
        last_played_at: '2026-12-02T18:25:00.000Z'
    }, t0 + 30000);
    assert.equal(res.scrobbleToRecord, null);
    state = res.nextState;

    // Poll 5: finished and moved to Track B
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Track B',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 2000,
        last_played_at: '2026-12-02T18:25:00.000Z'
    }, t0 + 152000);
    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.track_name, 'Pause Test');
});

test('Skipping while paused (after >=30s played) scrobbles the paused track', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:40:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: false,
        isPaused: true,
        source: 'currently-playing',
        track_name: 'Paused Skip',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 70000
    }, t0);
    state = res.nextState;

    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        isPaused: false,
        source: 'currently-playing',
        track_name: 'Next Track',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 1000
    }, t0 + 20000);

    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.track_name, 'Paused Skip');
});

test('Repeating the same track on loop emits scrobble on restart', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:50:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Loop Song',
        artist_name: 'Artist',
        duration_ms: 120000,
        progress_ms: 112000
    }, t0);
    state = res.nextState;

    // 10s later, repeated and now at 2s (even if >20s threshold in old code would fail at 22s)
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Loop Song',
        artist_name: 'Artist',
        duration_ms: 120000,
        progress_ms: 2000
    }, t0 + 10000);

    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.track_name, 'Loop Song');
    assert.equal(res.scrobbleToRecord.played_at, '2026-12-02T18:50:08.000Z');
});

test('Small rewind inside a track does NOT falsely trigger repeat scrobble', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T18:55:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Rewind Song',
        artist_name: 'Artist',
        duration_ms: 200000,
        progress_ms: 120000
    }, t0);
    state = res.nextState;

    // Rewound 15s back to 105s
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Rewind Song',
        artist_name: 'Artist',
        duration_ms: 200000,
        progress_ms: 105000
    }, t0 + 10000);

    assert.equal(res.scrobbleToRecord, null);
});

test('Backgrounded tab returning after 60s still scrobbles Track A (>=30s) when Track B is playing', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T19:00:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'BG Track',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 15000
    }, t0);
    state = res.nextState;

    // User returns to tab 60s later, Track B is at 10s -> BG Track played 50s more (15 + 50 = 65s)
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Track B',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 10000
    }, t0 + 60000);

    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.track_name, 'BG Track');
});

test('Stale poll >10 min does not fabricate wall-clock scrobble if track was <30s at last poll', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-02T19:00:00.000Z');

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Stale Track',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 10000
    }, t0);
    state = res.nextState;

    // 15 minutes later
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'New Track',
        artist_name: 'Artist',
        duration_ms: 180000,
        progress_ms: 5000,
        last_played_at: '2026-12-02T19:03:00.000Z'
    }, t0 + 15 * 60 * 1000);

    assert.equal(res.scrobbleToRecord, null);
    assert.equal(res.finishedUtsChanged, true);
});

// ============================================================================
// 2. Backend API & Deduplication Integration Tests (api/index.js)
// ============================================================================

async function withMockedServer(fn) {
    const originalFetch = global.fetch;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
    process.env.SUPABASE_PROJECT_URL = 'https://mock.supabase.co';
    process.env.SPOTIFY_CLIENT_ID = 'test-client-id';

    // Fresh require to pick up env vars
    delete require.cache[require.resolve('../api/index')];
    const app = require('../api/index');

    const server = http.createServer(app);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
        await fn({ baseUrl, app, setFetch: (mockFn) => { global.fetch = mockFn; }, originalFetch });
    } finally {
        global.fetch = originalFetch;
        await new Promise(resolve => server.close(resolve));
    }
}

test('API /api/spotify-now-playing, /api/spotify-scrobble, and /api/spotify-sync deduplication flow', async () => {
    await withMockedServer(async ({ baseUrl, setFetch, originalFetch }) => {
        const supabaseListens = [];
        let nextRowId = 1;
        let tokenRefreshCount = 0;
        let currentTokenState = {
            user_id: 'Vrak_23',
            refresh_token: 'rt_1',
            access_token: 'expired_at',
            expires_at: new Date(Date.now() - 60000).toISOString()
        };

        let spotifyNowPlayingResponse = {
            status: 200,
            body: {
                is_playing: false,
                progress_ms: 45000,
                item: {
                    id: 'sp_1',
                    name: 'Paused Song',
                    duration_ms: 200000,
                    artists: [{ name: 'Artist 1' }],
                    album: { name: 'Album 1', images: [{ url: 'https://img/1.jpg' }] }
                }
            }
        };

        let spotifyRecentItems = [
            {
                played_at: '2026-12-02T19:50:00.000Z',
                track: {
                    id: 'sp_0',
                    name: 'Earlier Song',
                    duration_ms: 180000,
                    artists: [{ name: 'Artist 0' }],
                    album: { name: 'Album 0', images: [{ url: 'https://img/0.jpg' }] }
                }
            }
        ];

        setFetch(async (url, opts = {}) => {
            const urlStr = String(url);
            if (urlStr.startsWith(baseUrl)) {
                return originalFetch(url, opts);
            }
            if (urlStr === 'https://accounts.spotify.com/api/token') {
                tokenRefreshCount++;
                currentTokenState = {
                    ...currentTokenState,
                    access_token: `fresh_at_${tokenRefreshCount}`,
                    refresh_token: `rt_${tokenRefreshCount + 1}`,
                    expires_at: new Date(Date.now() + 3600000).toISOString()
                };
                return new Response(JSON.stringify({
                    access_token: currentTokenState.access_token,
                    refresh_token: currentTokenState.refresh_token,
                    expires_in: 3600
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr.startsWith('https://mock.supabase.co/rest/v1/spotitracker_tokens')) {
                if ((opts.method || 'GET').toUpperCase() === 'PATCH') {
                    return new Response(null, { status: 204 });
                }
                return new Response(JSON.stringify([currentTokenState]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr.startsWith('https://mock.supabase.co/rest/v1/spotitracker_listens')) {
                const method = (opts.method || 'GET').toUpperCase();
                if (method === 'POST') {
                    const rows = JSON.parse(opts.body);
                    const inserted = [];
                    for (const r of rows) {
                        if (!supabaseListens.some(x => x.user_id === r.user_id && x.played_at === r.played_at)) {
                            const created = { ...r, id: nextRowId++ };
                            supabaseListens.push(created);
                            inserted.push(created);
                        }
                    }
                    return new Response(JSON.stringify(inserted), { status: 201, headers: { 'Content-Type': 'application/json' } });
                }
                if (method === 'DELETE') {
                    const u = new URL(urlStr);
                    const idFilter = u.searchParams.get('id') || '';
                    if (idFilter.startsWith('in.(') && idFilter.endsWith(')')) {
                        const ids = new Set(idFilter.slice(4, -1).split(',').map(Number));
                        for (let i = supabaseListens.length - 1; i >= 0; i--) {
                            if (ids.has(supabaseListens[i].id)) supabaseListens.splice(i, 1);
                        }
                    }
                    return new Response(null, { status: 204 });
                }
                // Parse gte / lte filters
                const u = new URL(urlStr);
                const filters = u.searchParams.getAll('played_at');
                let filtered = [...supabaseListens];
                for (const f of filters) {
                    if (f.startsWith('gte.')) {
                        const minMs = Date.parse(f.slice(4));
                        filtered = filtered.filter(x => Date.parse(x.played_at) >= minMs);
                    } else if (f.startsWith('lte.')) {
                        const maxMs = Date.parse(f.slice(4));
                        filtered = filtered.filter(x => Date.parse(x.played_at) <= maxMs);
                    }
                }
                if (u.searchParams.get('order') === 'id.asc') {
                    filtered.sort((a, b) => a.id - b.id);
                }
                return new Response(JSON.stringify(filtered), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr === 'https://api.spotify.com/v1/me/player/currently-playing') {
                const bodyInit = spotifyNowPlayingResponse.status === 204 ? null : JSON.stringify(spotifyNowPlayingResponse.body);
                return new Response(bodyInit, {
                    status: spotifyNowPlayingResponse.status,
                    headers: spotifyNowPlayingResponse.status === 204 ? {} : { 'Content-Type': 'application/json' }
                });
            }
            if (urlStr.startsWith('https://api.spotify.com/v1/me/player/recently-played')) {
                return new Response(JSON.stringify({ items: spotifyRecentItems }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }
            throw new Error(`Unexpected fetch: ${urlStr}`);
        });

        // 1. Concurrent /api/spotify-now-playing + /api/spotify-sync with expired token should refresh only ONCE
        const [npRes, syncRes1] = await Promise.all([
            originalFetch(`${baseUrl}/api/spotify-now-playing`),
            originalFetch(`${baseUrl}/api/spotify-sync`, { method: 'POST' })
        ]);
        const npJson = await npRes.json();
        const syncJson1 = await syncRes1.json();

        assert.equal(tokenRefreshCount, 1, 'Concurrent calls must share one token refresh lock');
        assert.equal(npJson.isPlaying, false);
        assert.equal(npJson.isPaused, true);
        assert.equal(npJson.source, 'currently-playing');
        assert.equal(npJson.played_at, null);
        assert.equal(npJson.last_played_at, '2026-12-02T19:50:00.000Z');
        assert.ok(Array.isArray(npJson.recent_items) && npJson.recent_items.length === 1);
        assert.ok(Number.isFinite(npJson.server_now_ms));
        assert.equal(syncJson1.inserted, 1);

        // 2. Live scrobble when skipped at 75% (not yet in recently-played)
        const scrobbleRes = await originalFetch(`${baseUrl}/api/spotify-scrobble`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                track_name: 'Skipped At 75',
                artist_name: 'Band X',
                album_name: 'Album X',
                duration_ms: 200000,
                spotify_track_id: 'sp_75',
                played_at: '2026-12-02T20:00:00.000Z'
            })
        });
        const scrobbleJson = await scrobbleRes.json();
        assert.equal(scrobbleJson.ok, true);
        assert.equal(scrobbleJson.inserted, true);
        assert.equal(scrobbleJson.row.track_name, 'Skipped At 75');
        assert.equal(supabaseListens.length, 2);

        // 3. Spotify later reports the same track 8s earlier in recently-played -> must NOT duplicate!
        spotifyRecentItems.unshift({
            played_at: '2026-12-02T19:59:52.000Z',
            track: {
                id: 'sp_75',
                name: 'Skipped At 75',
                duration_ms: 200000,
                artists: [{ name: 'Band X' }],
                album: { name: 'Album X', images: [] }
            }
        });
        const syncRes2 = await originalFetch(`${baseUrl}/api/spotify-sync`, { method: 'POST' });
        const syncJson2 = await syncRes2.json();
        assert.equal(syncJson2.inserted, 0, 'Duplicate from recently-played within window must be ignored');
        assert.equal(supabaseListens.length, 2);

        // 4. Short 35s song played twice 36s apart must BOTH be kept!
        const short1 = await originalFetch(`${baseUrl}/api/spotify-scrobble`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                track_name: 'Short Interlude',
                artist_name: 'Band Y',
                duration_ms: 35000,
                played_at: '2026-12-02T20:05:00.000Z'
            })
        });
        const short2 = await originalFetch(`${baseUrl}/api/spotify-scrobble`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                track_name: 'Short Interlude',
                artist_name: 'Band Y',
                duration_ms: 35000,
                played_at: '2026-12-02T20:05:36.000Z'
            })
        });
        assert.equal((await short1.json()).inserted, true);
        assert.equal((await short2.json()).inserted, true);
        assert.equal(supabaseListens.length, 4);

        // 5. If Spotify already put a track in recently-played, /api/spotify-scrobble adopts Spotify's canonical played_at
        const nowMs = Date.now();
        const canonicalIso = new Date(nowMs - 4000).toISOString();
        spotifyRecentItems.unshift({
            played_at: canonicalIso,
            track: {
                id: 'sp_canon',
                name: 'Canonical Song',
                duration_ms: 190000,
                artists: [{ name: 'Band Z' }],
                album: { name: 'Album Z', images: [] }
            }
        });
        const canonScrobbleRes = await originalFetch(`${baseUrl}/api/spotify-scrobble`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                track_name: 'Canonical Song',
                artist_name: 'Band Z',
                duration_ms: 190000,
                played_at: new Date(nowMs + 15000).toISOString(), // skewed +15s future clock!
                track_start_ms: nowMs - 194000
            })
        });
        const canonScrobbleJson = await canonScrobbleRes.json();
        assert.equal(canonScrobbleJson.inserted, true);
        assert.equal(canonScrobbleJson.row.played_at, canonicalIso, 'Must adopt Spotify canonical played_at and ignore future skew');
        assert.equal(supabaseListens.length, 5);

        // 6. Two simultaneous /api/spotify-scrobble calls from two tabs must result in ONLY 1 row after cleanup
        const raceTime = new Date(nowMs - 120000).toISOString();
        const raceTime2 = new Date(nowMs - 118000).toISOString();
        const [race1, race2] = await Promise.all([
            originalFetch(`${baseUrl}/api/spotify-scrobble`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ track_name: 'Race Track', artist_name: 'Band R', duration_ms: 200000, played_at: raceTime })
            }),
            originalFetch(`${baseUrl}/api/spotify-scrobble`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ track_name: 'Race Track', artist_name: 'Band R', duration_ms: 200000, played_at: raceTime2 })
            })
        ]);
        const r1 = await race1.json();
        const r2 = await race2.json();
        const raceMatches = supabaseListens.filter(x => x.track_name === 'Race Track');
        assert.equal(raceMatches.length, 1, 'Atomic post-insert cleanup must keep exactly 1 row when two tabs race');
        assert.equal([r1.inserted, r2.inserted].filter(Boolean).length, 1);

        // 7. Spotify idle (204 No Content) falls back to recently-played with source='recently-played'
        spotifyNowPlayingResponse = { status: 204, body: null };
        const idleNpRes = await originalFetch(`${baseUrl}/api/spotify-now-playing`);
        const idleNpJson = await idleNpRes.json();
        assert.equal(idleNpJson.isPlaying, false);
        assert.equal(idleNpJson.isPaused, false);
        assert.equal(idleNpJson.source, 'recently-played');
        assert.equal(idleNpJson.track_name, 'Canonical Song');
        assert.equal(idleNpJson.played_at, canonicalIso);
    });
});

test('State machine: backgrounded 170s track (starting from 1s) skipped before returning STILL scrobbles', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-03T01:09:11.000Z');

    // Poll 1: Eye for An Eye just started at 1s
    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Eye for An Eye',
        artist_name: 'Sylosis',
        duration_ms: 252946,
        progress_ms: 1000,
        server_now_ms: t0,
        recent_items: [{ track_name: 'Fuel', artist_name: 'Eminem, JID', played_at: '2026-12-03T01:09:13.701Z' }]
    }, t0);
    state = res.nextState;

    // 170s later, user skipped Eye for An Eye at 165s, Fracture is at 5s (Spotify did not put Eye for An Eye in recent_items)
    const t1 = t0 + 170000;
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Fracture',
        artist_name: 'Bleed From Within',
        duration_ms: 232600,
        progress_ms: 5000,
        server_now_ms: t1,
        recent_items: [{ track_name: 'Fuel', artist_name: 'Eminem, JID', played_at: '2026-12-03T01:09:13.701Z' }]
    }, t1);

    assert.ok(res.scrobbleToRecord, 'Must scrobble skipped Eye for An Eye even if last poll was at 1s');
    assert.equal(res.scrobbleToRecord.track_name, 'Eye for An Eye');
});

test('State machine: Spotify mid-play log in recent_items prevents duplicate scrobble on later pause/skip', () => {
    let state = live.createInitialPlaybackState();
    const t0 = Date.parse('2026-12-03T00:58:10.000Z');

    // Poll 1: Return to Hangar at 7s
    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Return to Hangar',
        artist_name: 'Megadeth',
        duration_ms: 239413,
        progress_ms: 7000,
        server_now_ms: t0,
        recent_items: []
    }, t0);
    state = res.nextState;

    // Poll 2 (100s later): User paused/transferred at 103s and Spotify logged Return to Hangar at 00:59:46
    const t1 = t0 + 100000;
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: false,
        isPaused: true,
        source: 'currently-playing',
        track_name: 'Return to Hangar',
        artist_name: 'Megadeth',
        duration_ms: 239413,
        progress_ms: 103000,
        server_now_ms: t1,
        recent_items: [{
            track_name: 'Return to Hangar',
            artist_name: 'Megadeth',
            played_at: '2026-12-03T00:59:46.618Z'
        }]
    }, t1);
    assert.equal(res.scrobbleToRecord, null);
    assert.equal(res.shouldSync, true);
    state = res.nextState;

    // Poll 3 (4 minutes later): User resumed and skipped to Critical Darling -> MUST NOT duplicate Return to Hangar!
    const t2 = t1 + 240000;
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Critical Darling',
        artist_name: 'Slipknot',
        duration_ms: 385818,
        progress_ms: 5000,
        server_now_ms: t2,
        recent_items: [{
            track_name: 'Return to Hangar',
            artist_name: 'Megadeth',
            played_at: '2026-12-03T00:59:46.618Z'
        }]
    }, t2);
    assert.equal(res.scrobbleToRecord, null, 'Already accounted in recent_items -> must not emit duplicate scrobble');
    assert.equal(res.shouldSync, true);
});

test('State machine: uses server_now_ms even when client clock is 2 minutes ahead', () => {
    let state = live.createInitialPlaybackState();
    const serverT0 = Date.parse('2026-12-03T01:00:00.000Z');
    const skewedClientT0 = serverT0 + 120000; // +2 min skew

    let res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Clock Song',
        artist_name: 'Band',
        duration_ms: 200000,
        progress_ms: 40000,
        server_now_ms: serverT0
    }, skewedClientT0);
    state = res.nextState;

    const serverT1 = serverT0 + 10000;
    const skewedClientT1 = serverT1 + 120000;
    res = live.evaluateLivePlaybackPoll(state, {
        isPlaying: true,
        source: 'currently-playing',
        track_name: 'Next Song',
        artist_name: 'Band',
        duration_ms: 200000,
        progress_ms: 2000,
        server_now_ms: serverT1
    }, skewedClientT1);

    assert.ok(res.scrobbleToRecord);
    assert.equal(res.scrobbleToRecord.played_at, '2026-12-03T01:00:08.000Z', 'Timestamp must match server UTC, ignoring browser clock skew');
});

test('API automatically force-refreshes cached access_token if Spotify rejects it with 401', async () => {
    await withMockedServer(async ({ baseUrl, setFetch, originalFetch }) => {
        let refreshCalls = 0;
        let currentTokenState = {
            user_id: 'Vrak_23',
            refresh_token: 'rt_valid',
            access_token: 'stale_revoked_at',
            // Still valid according to expires_at, but revoked on Spotify's side!
            expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString()
        };

        setFetch(async (url, opts = {}) => {
            const urlStr = String(url);
            if (urlStr.startsWith(baseUrl)) return originalFetch(url, opts);
            if (urlStr === 'https://accounts.spotify.com/api/token') {
                refreshCalls++;
                currentTokenState = {
                    ...currentTokenState,
                    access_token: 'fresh_working_at',
                    refresh_token: 'rt_valid_2',
                    expires_at: new Date(Date.now() + 3600000).toISOString()
                };
                return new Response(JSON.stringify({
                    access_token: currentTokenState.access_token,
                    refresh_token: currentTokenState.refresh_token,
                    expires_in: 3600
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr.startsWith('https://mock.supabase.co/rest/v1/spotitracker_tokens')) {
                if ((opts.method || 'GET').toUpperCase() === 'PATCH') {
                    return new Response(null, { status: 204 });
                }
                return new Response(JSON.stringify([currentTokenState]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr.startsWith('https://mock.supabase.co/rest/v1/spotitracker_listens')) {
                if ((opts.method || 'GET').toUpperCase() === 'POST') {
                    const rows = JSON.parse(opts.body);
                    return new Response(JSON.stringify(rows.map((r, idx) => ({ ...r, id: idx + 1 }))), {
                        status: 201,
                        headers: { 'Content-Type': 'application/json' }
                    });
                }
                return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            if (urlStr.startsWith('https://api.spotify.com/v1/me/player/recently-played')) {
                const auth = opts.headers?.Authorization || '';
                if (auth === 'Bearer stale_revoked_at') {
                    return new Response(JSON.stringify({ error: { status: 401, message: 'Missing/invalid/expired access token' } }), {
                        status: 401,
                        headers: { 'Content-Type': 'application/json' }
                    });
                }
                return new Response(JSON.stringify({
                    items: [{
                        played_at: '2026-12-02T20:10:00.000Z',
                        track: {
                            id: 'sp_ok',
                            name: 'Recovered Song',
                            duration_ms: 180000,
                            artists: [{ name: 'Artist OK' }],
                            album: { name: 'Album OK', images: [] }
                        }
                    }]
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }
            throw new Error(`Unexpected fetch: ${urlStr}`);
        });

        const res = await originalFetch(`${baseUrl}/api/spotify-sync`, { method: 'POST' });
        assert.equal(res.status, 200);
        const json = await res.json();
        assert.equal(json.ok, true);
        assert.equal(json.inserted, 1);
        assert.equal(refreshCalls, 1);
    });
});

test('API /api/spotify-status and /api/spotify-token protect owner tokens and handle PKCE race/revocation', async () => {
    const crypto = require('node:crypto');
    await withMockedServer(async ({ baseUrl, setFetch, originalFetch }) => {
        const secret = process.env.LASTFM_SHARED_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.OWNER_SESSION_SECRET;
        const payload = Buffer.from(JSON.stringify({
            username: 'Vrak_23',
            isOwner: true,
            expiresAt: Date.now() + 60000
        })).toString('base64url');
        const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
        const ownerCookie = `tunetracker_owner_session=${encodeURIComponent(`${payload}.${sig}`)}`;

        let tokenRow = {
            user_id: 'Vrak_23',
            refresh_token: 'rt_1',
            access_token: 'expired_at',
            expires_at: new Date(Date.now() - 60000).toISOString()
        };
        let simulatePeerRotationOnInvalidGrant = true;

        setFetch(async (url, opts = {}) => {
            const urlStr = String(url);
            if (urlStr.startsWith(baseUrl)) return originalFetch(url, opts);

            if (urlStr === 'https://accounts.spotify.com/api/token') {
                if (simulatePeerRotationOnInvalidGrant) {
                    // Simulate another serverless instance having just rotated rt_1 -> rt_2 in Supabase
                    tokenRow = {
                        user_id: 'Vrak_23',
                        refresh_token: 'rt_2',
                        access_token: 'peer_fresh_at',
                        expires_at: new Date(Date.now() + 3600000).toISOString()
                    };
                    return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token revoked' }), {
                        status: 400,
                        headers: { 'Content-Type': 'application/json' }
                    });
                }
                return new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'Refresh token revoked' }), {
                    status: 400,
                    headers: { 'Content-Type': 'application/json' }
                });
            }

            if (urlStr.startsWith('https://mock.supabase.co/rest/v1/spotitracker_tokens')) {
                if ((opts.method || 'GET').toUpperCase() === 'PATCH') {
                    const patch = JSON.parse(opts.body);
                    tokenRow = { ...tokenRow, ...patch };
                    return new Response(null, { status: 204 });
                }
                return new Response(JSON.stringify(tokenRow ? [tokenRow] : []), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' }
                });
            }

            throw new Error(`Unexpected fetch: ${urlStr}`);
        });

        // 1. Unauthenticated /api/spotify-token must return 401
        const unauthRes = await originalFetch(`${baseUrl}/api/spotify-token`);
        assert.equal(unauthRes.status, 401);

        // 2. /api/spotify-status exposes only boolean connection state, no tokens
        const statusRes = await originalFetch(`${baseUrl}/api/spotify-status`);
        assert.equal(statusRes.status, 200);
        const statusJson = await statusRes.json();
        assert.equal(statusJson.connected, true);
        assert.equal(statusJson.refresh_token, undefined);
        assert.equal(statusJson.access_token, undefined);

        // 3. Peer rotation recovery on invalid_grant: returns peer_fresh_at without clearing rt_2
        const tokRes = await originalFetch(`${baseUrl}/api/spotify-token`, {
            headers: { cookie: ownerCookie }
        });
        assert.equal(tokRes.status, 200);
        const tokJson = await tokRes.json();
        assert.equal(tokJson.ok, true);
        assert.equal(tokJson.connected, true);
        assert.equal(tokJson.access_token, 'peer_fresh_at');
        assert.equal(tokJson.refresh_token, undefined);
        assert.equal(tokenRow.refresh_token, 'rt_2');

        // 4. Genuine revocation (no peer rotation) clears dead refresh_token & reports connected: false
        simulatePeerRotationOnInvalidGrant = false;
        tokenRow.expires_at = new Date(Date.now() - 60000).toISOString();
        const revokedRes = await originalFetch(`${baseUrl}/api/spotify-token`, {
            headers: { cookie: ownerCookie }
        });
        assert.equal(revokedRes.status, 200);
        const revokedJson = await revokedRes.json();
        assert.equal(revokedJson.ok, false);
        assert.equal(revokedJson.connected, false);
        assert.equal(tokenRow.refresh_token, null);

        const statusAfter = await originalFetch(`${baseUrl}/api/spotify-status`);
        const statusAfterJson = await statusAfter.json();
        assert.equal(statusAfterJson.connected, false);
    });
});
