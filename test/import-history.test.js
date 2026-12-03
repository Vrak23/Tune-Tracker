const test = require('node:test');
const assert = require('node:assert/strict');
const {
    parseCsvRows,
    parseTimestampMs,
    parseLastFmCsv,
    parseJsonHistory,
    filterAndDedupeRecords
} = require('../scripts/import_history_to_supabase');

test('parseCsvRows handles quoted fields, escaped quotes, and CRLF', () => {
    const csv = '"Metallica","Master of Puppets","Battery, ""Live""","30 Nov 2026 23:14"\r\nMuse,Absolution,Hysteria,1794700000\r\n';
    const rows = parseCsvRows(csv);
    assert.equal(rows.length, 2);
    assert.deepEqual(rows[0], ['Metallica', 'Master of Puppets', 'Battery, "Live"', '30 Nov 2026 23:14']);
    assert.deepEqual(rows[1], ['Muse', 'Absolution', 'Hysteria', '1794700000']);
});

test('parseLastFmCsv supports headerless benjaminbenben CSV and headered CSV', () => {
    const headerless = '"Eminem","The Eminem Show","Without Me","15 Nov 2026 14:30"\n';
    const r1 = parseLastFmCsv(headerless, 'Vrak_23');
    assert.equal(r1.length, 1);
    assert.equal(r1[0].track_name, 'Without Me');
    assert.equal(r1[0].artist_name, 'Eminem');
    assert.equal(r1[0].album_name, 'The Eminem Show');
    assert.equal(r1[0].played_at, '2026-11-15T14:30:00.000Z');

    const withHeader = 'uts,utc_time,artist,artist_mbid,album,album_mbid,track,track_mbid\n1794753000,15 Nov 2026 14:30,Kendrick Lamar,,GNX,,luther,\n';
    const r2 = parseLastFmCsv(withHeader, 'Vrak_23');
    assert.equal(r2.length, 1);
    assert.equal(r2[0].track_name, 'luther');
    assert.equal(r2[0].artist_name, 'Kendrick Lamar');
    assert.equal(r2[0].played_at, new Date(1794753000 * 1000).toISOString());
});

test('parseJsonHistory handles Spotify Extended Streaming History with >=30s filter and Last.fm recenttracks JSON', () => {
    const spotifyJson = [
        {
            ts: '2026-11-05T18:00:00Z',
            ms_played: 15000,
            master_metadata_track_name: 'Too Short',
            master_metadata_album_artist_name: 'Artist A',
            master_metadata_album_album_name: 'Album A',
            spotify_track_uri: 'spotify:track:short1'
        },
        {
            ts: '2026-11-05T18:03:00Z',
            ms_played: 185000,
            master_metadata_track_name: 'Valid Song',
            master_metadata_album_artist_name: 'Artist B',
            master_metadata_album_album_name: 'Album B',
            spotify_track_uri: 'spotify:track:valid123'
        }
    ];
    const rSpot = parseJsonHistory(spotifyJson, { userId: 'Vrak_23', minMs: 30000 });
    assert.equal(rSpot.length, 1);
    assert.equal(rSpot[0].track_name, 'Valid Song');
    assert.equal(rSpot[0].spotify_track_id, 'valid123');
    assert.equal(rSpot[0].duration_ms, 185000);

    const lfmJson = {
        recenttracks: {
            track: [
                { name: 'Playing Now', artist: { '#text': 'A' }, '@attr': { nowplaying: 'true' } },
                { name: 'Scrobbled', artist: { '#text': 'B' }, album: { '#text': 'Alb' }, date: { uts: '1795000000' } }
            ]
        }
    };
    const rLfm = parseJsonHistory(lfmJson, { userId: 'Vrak_23' });
    assert.equal(rLfm.length, 1);
    assert.equal(rLfm[0].track_name, 'Scrobbled');
    assert.equal(rLfm[0].album_name, 'Alb');
});

test('filterAndDedupeRecords enforces window bounds, 60s dedupe, and unique played_at keys', () => {
    const raw = [
        { user_id: 'Vrak_23', played_at: '2026-10-16T00:39:28.000Z', track_name: 'Before', artist_name: 'X' },
        { user_id: 'Vrak_23', played_at: '2026-11-10T10:00:00.000Z', track_name: 'Fuel', artist_name: 'Eminem' },
        { user_id: 'Vrak_23', played_at: '2026-11-10T10:00:30.000Z', track_name: 'Fuel (Remix)', artist_name: 'Eminem' },
        { user_id: 'Vrak_23', played_at: '2026-11-10T10:00:00.000Z', track_name: 'Different', artist_name: 'Other' },
        { user_id: 'Vrak_23', played_at: '2026-12-01T11:21:34.000Z', track_name: 'AtSupabaseStart', artist_name: 'Z' }
    ];
    const res = filterAndDedupeRecords(raw, {
        from: '2026-10-16T00:39:29Z',
        to: '2026-12-01T11:21:34Z'
    });
    assert.equal(res.length, 2);
    assert.equal(res[0].track_name, 'Fuel');
    assert.equal(res[1].track_name, 'Different');
    assert.notEqual(res[0].played_at, res[1].played_at);
    assert.ok(parseTimestampMs(res[1].played_at) > parseTimestampMs('2026-11-10T10:00:00.000Z'));
});
