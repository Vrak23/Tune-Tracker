const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { after, before, test } = require('node:test');

const {
    getDefaultRangeForPlaylist,
    computeStreamsForTracks
} = require('./streams');

const app = require('./index');

let server;

before(async () => {
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
});

after(async () => {
    await new Promise((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
    });
});

function postJson(reqPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const bodyStr = JSON.stringify(body);
        const req = http.request({
            host: '127.0.0.1',
            port: server.address().port,
            path: reqPath,
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'content-length': String(Buffer.byteLength(bodyStr)),
                ...headers
            }
        }, res => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: JSON.parse(Buffer.concat(chunks).toString())
            }));
        });
        req.on('error', reject);
        req.write(bodyStr);
        req.end();
    });
}

test('getDefaultRangeForPlaylist resolves semestral, compilation, and fallback ranges', () => {
    assert.deepEqual(
        getDefaultRangeForPlaylist({ cycleYear: '2026', cycleHalf: '1' }),
        { range_start: '2025-11-21', range_end: '2026-05-20' }
    );
    assert.deepEqual(
        getDefaultRangeForPlaylist({ cycleYear: '2026', cycleHalf: '2' }),
        { range_start: '2026-05-21', range_end: '2026-11-20' }
    );
    assert.deepEqual(
        getDefaultRangeForPlaylist({ releaseType: 'Compilación', title: 'Steps 2026' }),
        { range_start: '2026-01-01', range_end: '2026-12-20' }
    );
    assert.deepEqual(
        getDefaultRangeForPlaylist({ title: 'The Found Lights', releaseDate: '2025-12-15' }),
        { range_start: '2025-01-01', range_end: '2025-12-15' }
    );
});

test('computeStreamsForTracks handles history_months, listens, crossing cutoff, tidal fallback, and TBA', () => {
    const mockHistory = {
        tracksLookup: {
            'new rules:::dua lipa': {
                name: 'New Rules',
                artist: 'Dua Lipa',
                uri: 'spotify:track:2ekn2ttSfGqwhhate0LSR0',
                months: { '2026-06': 3, '2026-09': 2, '2026-10': 4, '2026-11': 1 },
                years: { '2026': 10 }
            },
            'tidal song:::artist a': {
                name: 'Tidal Song',
                artist: 'Artist A',
                uri: 'spotify:track:tidal1',
                months: {},
                years: { '2025': 7 }
            }
        }
    };

    const listens = [
        { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa' },
        { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa' },
        { spotify_track_id: 'pure1', track_name: 'Fresh Track', artist_name: 'New Artist' }
    ];

    const tracks = [
        { id: 't1', title: 'New Rules', artist: 'Dua Lipa', uri: 'spotify:track:2ekn2ttSfGqwhhate0LSR0' },
        { id: 't2', title: 'Fresh Track', artist: 'New Artist', spotify_track_id: 'pure1' },
        { id: 't3', title: 'Hidden', artist: 'Mystery', is_tba: true, plays: 99 }
    ];

    // Rango cruza 2026-10-16: suma jun-sep (5) + max(histOctNov=5, listens=2) = 10
    const crossed = computeStreamsForTracks({
        tracks,
        rangeStart: '2026-05-21',
        rangeEnd: '2026-11-20',
        unifiedHistory: mockHistory,
        listensInRange: listens
    });
    assert.deepEqual(crossed, [
        { id: 't1', streams: 10, plays: 10, source: 'history_months' },
        { id: 't2', streams: 1, plays: 1, source: 'listens' },
        { id: 't3', streams: 0, plays: 0, source: 'none' }
    ]);

    // Rango anual completo que cruza 2026-10-16 y llega hasta Dic 2026:
    // jun-sep (5) + max(histOctNov=5, liveOctNov=2) + liveDec (3) = 13 sin doble conteo
    const fullYearCrossed = computeStreamsForTracks({
        tracks: [{ id: 't1', title: 'New Rules', artist: 'Dua Lipa', uri: 'spotify:track:2ekn2ttSfGqwhhate0LSR0' }],
        rangeStart: '2026-01-01',
        rangeEnd: '2026-12-20',
        unifiedHistory: mockHistory,
        listensInRange: [
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-10-20T12:00:00Z' },
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-11-05T12:00:00Z' },
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-12-02T10:00:00Z' },
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-12-02T10:00:25Z' }, // duplicado <60s
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-12-05T10:00:00Z' },
            { spotify_track_id: '2ekn2ttSfGqwhhate0LSR0', track_name: 'New Rules', artist_name: 'Dua Lipa', played_at: '2026-12-10T10:00:00Z' }
        ]
    });
    assert.deepEqual(fullYearCrossed, [
        { id: 't1', streams: 13, plays: 13, source: 'history+listens' }
    ]);

    // Fallback Era Tidal prioriza tidal_override sobre tidal_estimates y history_year
    const tidalOverride = computeStreamsForTracks({
        tracks: [{ id: 'tidal', title: 'Tidal Song', artist: 'Artist A', uri: 'spotify:track:tidal1' }],
        rangeStart: '2025-08-16',
        rangeEnd: '2025-12-31',
        unifiedHistory: mockHistory,
        listensInRange: [],
        tidalEstimates: {
            tracks: {
                'tidalsong:::artista': { name: 'Tidal Song', artist: 'Artist A', plays: 12, years: { '2025': 12 } }
            }
        },
        streamOverridesTracks: {
            'tidal song:::artist a': {
                name: 'Tidal Song',
                artist: 'Artist A',
                years: { '2025': 19 }
            }
        }
    });
    assert.deepEqual(tidalOverride, [{ id: 'tidal', streams: 19, plays: 19, source: 'tidal_override' }]);

    // Fallback a tidal_estimates JSON cuando no hay override manual
    const tidalJson = computeStreamsForTracks({
        tracks: [{ id: 'tidal', title: 'Tidal Song', artist: 'Artist A', uri: 'spotify:track:tidal1' }],
        rangeStart: '2025-08-16',
        rangeEnd: '2025-12-31',
        unifiedHistory: mockHistory,
        listensInRange: [],
        tidalEstimates: {
            tracks: {
                'tidalsong:::artista': { name: 'Tidal Song', artist: 'Artist A', streams: 12, plays: 12, years: { '2025': 12 } }
            }
        },
        streamOverridesTracks: {}
    });
    assert.deepEqual(tidalJson, [{ id: 'tidal', streams: 12, plays: 12, source: 'tidal_override' }]);
});

test('POST /api/v1/molva/streams enforces optional API key, validates input, and returns computed streams', async () => {
    const prevKey = process.env.MOLVA_API_KEY;
    const originalFetch = global.fetch;

    global.fetch = async (input) => {
        const urlStr = String(input);
        if (urlStr.includes('/rest/v1/spotitracker_listens')) {
            return {
                ok: true,
                text: async () => JSON.stringify([
                    {
                        played_at: '2026-12-10T15:00:00Z',
                        track_name: 'Fuel',
                        artist_name: 'Eminem',
                        spotify_track_id: 'sp_fuel'
                    },
                    {
                        played_at: '2026-12-11T15:00:00Z',
                        track_name: 'Fuel',
                        artist_name: 'Eminem',
                        spotify_track_id: 'sp_fuel'
                    }
                ])
            };
        }
        if (urlStr.includes('/rest/v1/spotitracker_profile')) {
            return {
                ok: true,
                text: async () => JSON.stringify([{ state: { streamOverrides: { tracks: {} } } }])
            };
        }
        return { ok: true, text: async () => '[]' };
    };

    try {
        // 1. Con MOLVA_API_KEY configurada, debe exigirla
        process.env.MOLVA_API_KEY = 'molva-secret-key';

        const unauth = await postJson('/api/v1/molva/streams', {
            tracks: [],
            range_start: '2026-12-01',
            range_end: '2026-12-20'
        });
        assert.equal(unauth.status, 401);

        const wrongKey = await postJson('/api/v1/molva/streams', {
            tracks: [],
            range_start: '2026-12-01',
            range_end: '2026-12-20'
        }, { 'x-api-key': 'wrong-key' });
        assert.equal(wrongKey.status, 401);

        // 2. Validaciones de entrada con x-api-key válida
        const invalidRange = await postJson('/api/v1/molva/streams', {
            tracks: [{ id: '1', title: 'Fuel', artist: 'Eminem' }],
            range_start: '2026-12-20',
            range_end: '2026-12-01'
        }, { 'x-api-key': 'molva-secret-key' });
        assert.equal(invalidRange.status, 400);

        const missingRange = await postJson('/api/v1/molva/streams', {
            tracks: [{ id: '1', title: 'Fuel', artist: 'Eminem' }]
        }, { 'x-api-key': 'molva-secret-key' });
        assert.equal(missingRange.status, 400);

        // 3. Cálculo real con Authorization: Bearer
        const okRes = await postJson('/api/v1/molva/streams', {
            tracks: [
                { id: 'fuel-1', title: 'Fuel', artist: 'Eminem', spotify_track_id: 'sp_fuel' }
            ],
            range_start: '2026-12-01',
            range_end: '2026-12-20'
        }, { authorization: 'Bearer molva-secret-key' });

        assert.equal(okRes.status, 200);
        assert.equal(okRes.body.ok, true);
        assert.equal(okRes.body.success, true);
        assert.deepEqual(okRes.body.results, [
            { id: 'fuel-1', streams: 2, plays: 2, source: 'listens' }
        ]);
        assert.equal(okRes.body.meta.served_by, 'tune-tracker-api');
        assert.equal(okRes.body.meta.listens_rows_checked, 2);
        assert.equal(okRes.body.meta.streams_rows_checked, 2);
        assert.equal(okRes.body.meta.tidal_loaded, true);

        // 4. Rango derivado automáticamente por ciclo + unified_history real
        const autoRangeRes = await postJson('/api/v1/molva/streams', {
            tracks: [
                { id: 'nr', title: 'New Rules', artist: 'Dua Lipa', uri: 'spotify:track:2ekn2ttSfGqwhhate0LSR0' }
            ],
            cycle_year: '2020',
            cycle_half: '1'
        }, { 'x-api-key': 'molva-secret-key' });

        assert.equal(autoRangeRes.status, 200);
        assert.equal(autoRangeRes.body.range_start, '2019-11-21');
        assert.equal(autoRangeRes.body.range_end, '2020-05-20');
        assert.equal(autoRangeRes.body.results[0].id, 'nr');
        assert.equal(autoRangeRes.body.results[0].streams, 7);
        assert.equal(autoRangeRes.body.results[0].plays, 7);
        assert.equal(autoRangeRes.body.results[0].source, 'history_months');
        assert.equal(autoRangeRes.body.meta.history_loaded, true);
    } finally {
        global.fetch = originalFetch;
        if (prevKey === undefined) delete process.env.MOLVA_API_KEY;
        else process.env.MOLVA_API_KEY = prevKey;
    }
});
