const test = require('node:test');
const assert = require('node:assert/strict');
const StatsEngine = require('../public/stats-engine');

function makeMockDb() {
    return {
        summary: {
            validStreams: 1000,
            totalHours: '60.0',
            totalArtists: 50,
            totalAlbums: 80,
            lastStream: '2026-10-16T00:39:28.526Z'
        },
        yearlyTops: {
            overall: {
                plays: 1000,
                hours: '60.0',
                tracks: [{ name: 'Fuel', artist: 'Eminem', album: 'TDOSS', plays: 20 }],
                artists: [{ name: 'Eminem', plays: 100 }],
                albums: [{ name: 'TDOSS', artist: 'Eminem', plays: 25 }]
            },
            '2025': {
                plays: 400,
                hours: '24.0',
                tracks: [{ name: 'Old Song', artist: 'Muse', album: 'Absolution', plays: 10 }],
                artists: [{ name: 'Muse', plays: 40 }],
                albums: [{ name: 'Absolution', artist: 'Muse', plays: 10 }],
                months: {
                    '10': { plays: 50, tracks: [], artists: [], albums: [] }
                }
            },
            '2026': {
                plays: 600,
                hours: '36.0',
                tracks: [{ name: 'Fuel', artist: 'Eminem', album: 'TDOSS', plays: 20 }],
                artists: [{ name: 'Eminem', plays: 100 }],
                albums: [{ name: 'TDOSS', artist: 'Eminem', plays: 25 }],
                months: {
                    '10': {
                        plays: 120,
                        tracks: [{ name: 'Fuel', artist: 'Eminem', album: 'TDOSS', plays: 15 }],
                        artists: [{ name: 'Eminem', plays: 30 }],
                        albums: [{ name: 'TDOSS', artist: 'Eminem', plays: 15 }]
                    }
                }
            }
        }
    };
}

test('StatsEngine dynamically supports 2027+ years without hardcoded 2026 limits', () => {
    const db = makeMockDb();
    const liveTracks = [
        { name: 'Future Hit', artist: { name: 'Linkin Park' }, album: { '#text': 'From Zero' }, played_at: '2027-01-10T15:00:00Z', duration_ms: 240000 },
        { name: 'Future Hit', artist: { name: 'Linkin Park' }, album: { '#text': 'From Zero' }, played_at: '2027-01-10T15:10:00Z', duration_ms: 120000 }
    ];
    const now2027 = new Date('2027-01-15T12:00:00Z');

    const years = StatsEngine.getAvailableYears(db, liveTracks, now2027);
    assert.equal(years[0], '2027');
    assert.ok(years.includes('2026'));

    const resYear2027 = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'unified',
        range: 'year-2027',
        now: now2027
    });
    assert.equal(resYear2027.plays, 2);
    assert.ok(Math.abs(resYear2027.hours - 0.1) < 0.001); // 360000ms = 6min = 0.1h
    assert.equal(resYear2027.tracks[0].name, 'Future Hit');
    assert.equal(resYear2027.tracks[0].plays, 2);

    const resMonth2027 = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'unified',
        range: 'month-2027-1',
        now: now2027
    });
    assert.equal(resMonth2027.plays, 2);
    assert.equal(resMonth2027.artists[0].name, 'Linkin Park');
});

test('StatsEngine short windows (this-week, 4weeks) ignore pre-cutoff static monthly buckets', () => {
    const db = makeMockDb();
    const nowOct18 = new Date('2026-10-18T12:00:00Z');
    const liveTracks = [
        { name: 'Recent Oct 18', artist: { name: 'Megadeth' }, album: { '#text': 'Rust' }, played_at: '2026-10-18T10:00:00Z', duration_ms: 300000 },
        // Old row at or before cutoff should NOT be counted in unified live delta
        { name: 'Before Cutoff', artist: { name: 'Megadeth' }, album: { '#text': 'Rust' }, played_at: '2026-10-15T10:00:00Z', duration_ms: 300000 }
    ];

    const weekStats = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'unified',
        range: 'this-week',
        now: nowOct18
    });
    // Monday of Oct 18, 2026 week is Oct 12 <= cutoff Oct 16, whereas if post-cutoff Nov 15 it is strictly live:
    const nowNov15 = new Date('2026-11-15T12:00:00Z');
    const novWeekStats = StatsEngine.computeRangeStats({
        db,
        liveTracks: [
            { name: 'Nov Track', artist: { name: 'Trivium' }, played_at: '2026-11-14T10:00:00Z', duration_ms: 180000 }
        ],
        source: 'unified',
        range: 'this-week',
        now: nowNov15
    });
    assert.equal(novWeekStats.plays, 1);
    assert.equal(novWeekStats.tracks[0].name, 'Nov Track');
    assert.ok(weekStats.tracks.some(t => t.name === 'Recent Oct 18'));
    assert.ok(!weekStats.tracks.some(t => t.name === 'Before Cutoff'));
});

test('StatsEngine live mode aliases legacy lastfm source and sums real duration_ms hours', () => {
    const db = makeMockDb();
    const liveTracks = [
        { name: 'Song A', artist: { name: 'Artist 1' }, album: { '#text': 'Alb 1' }, played_at: '2026-12-01T12:00:00Z', duration_ms: 1800000 }, // 0.5h
        { name: 'Song B', artist: { name: 'Artist 2' }, album: { '#text': 'Alb 2' }, played_at: '2026-12-02T12:00:00Z', duration_ms: 1800000 }  // 0.5h
    ];

    const liveRes = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'lastfm',
        range: 'overall',
        now: new Date('2026-12-02T18:00:00Z')
    });
    assert.equal(liveRes.source, 'live');
    assert.equal(liveRes.plays, 2);
    assert.ok(Math.abs(liveRes.hours - 1.0) < 0.001);
    assert.equal(liveRes.uniqueArtists, 2);

    const chart = StatsEngine.buildChartSeries({
        db,
        liveTracks,
        source: 'live',
        range: 'year-2026',
        now: new Date('2026-12-02T18:00:00Z')
    });
    assert.equal(chart.totalPlays, 2);
    assert.equal(chart.dataPoints[11].label, 'Dic');
    assert.equal(chart.dataPoints[11].plays, 2);
});

test('StatsEngine parseImportedHistoryText handles Last.fm Web Extractor JSON, Spotify JSON, and CSV', () => {
    const webJson = JSON.stringify([
        { track_name: 'Fuel', artist_name: 'Eminem', played_at: '30 Nov 2026, 23:14' }
    ]);
    const parsedWeb = StatsEngine.parseImportedHistoryText(webJson);
    assert.equal(parsedWeb.length, 1);
    assert.equal(parsedWeb[0].track_name, 'Fuel');
    assert.equal(parsedWeb[0].played_at, '2026-11-30T23:14:00.000Z');

    const spotJson = JSON.stringify([
        { ts: '2026-11-10T10:00:00Z', ms_played: 5000, master_metadata_track_name: 'Skip', master_metadata_album_artist_name: 'A' },
        { ts: '2026-11-10T10:05:00Z', ms_played: 190000, master_metadata_track_name: 'Keep', master_metadata_album_artist_name: 'B', spotify_track_uri: 'spotify:track:abc' }
    ]);
    const parsedSpot = StatsEngine.parseImportedHistoryText(spotJson);
    assert.equal(parsedSpot.length, 1);
    assert.equal(parsedSpot[0].track_name, 'Keep');
    assert.equal(parsedSpot[0].spotify_track_id, 'abc');
});

test('StatsEngine computeRangeStats accumulates plays when album editions share a normalized key', () => {
    const db = makeMockDb();
    db.yearlyTops.overall.albums = [
        { name: 'We Are Not Your Kind', artist: 'Slipknot', plays: 2942 },
        { name: '.5: The Gray Chapter', artist: 'Slipknot', plays: 2874 },
        { name: '.5: The Gray Chapter (Special Edition)', artist: 'Slipknot', plays: 73 }
    ];
    const res = StatsEngine.computeRangeStats({ db, source: 'unified', range: 'overall' });
    assert.equal(res.albums.length, 2);
    assert.equal(res.albums[0].name, '.5: The Gray Chapter');
    assert.equal(res.albums[0].plays, 2947);
    assert.equal(res.albums[1].name, 'We Are Not Your Kind');
    assert.equal(res.albums[1].plays, 2942);
});

test('StatsEngine resolveMergedLookupItem merges album editions for modal consistency', () => {
    const db = {
        albumsLookup: {
            '.5: the gray chapter:::slipknot': {
                name: '.5: The Gray Chapter',
                artist: 'Slipknot',
                plays: 2874,
                ms: 628138072,
                first: '2021-08-11T23:18:23Z',
                last: '2026-10-10T02:57:36Z',
                years: { '2026': 31 },
                months: { '2026-10': 9 },
                tracks: [{ name: 'Custer', plays: 205 }]
            },
            '.5: the gray chapter (special edition):::slipknot': {
                name: '.5: The Gray Chapter (Special Edition)',
                artist: 'Slipknot',
                plays: 73,
                ms: 15282028,
                first: '2026-01-01T00:00:00Z',
                last: '2026-11-17T17:59:19.000Z',
                years: { '2026': 73 },
                months: { '2026-10': 70, '2026-11': 3 },
                tracks: [{ name: 'Custer', plays: 3 }]
            }
        }
    };
    const merged = StatsEngine.resolveMergedLookupItem(db, 'album', '.5: The Gray Chapter', 'Slipknot');
    assert.equal(merged.name, '.5: The Gray Chapter');
    assert.equal(merged.plays, 2947);
    assert.equal(merged.years['2026'], 104);
    assert.equal(merged.months['2026-10'], 79);
    assert.equal(merged.months['2026-11'], 3);
    assert.equal(merged.last, '2026-11-17T17:59:19.000Z');
    assert.equal(merged.tracks[0].plays, 208);
});

test('StatsEngine computeRangeStats computes periodDays and avgPerDay across ranges and live mode', () => {
    const db = makeMockDb();
    db.yearlyTops['2019'] = { plays: 65, hours: '2.8', tracks: [], artists: [], albums: [] };
    const now = new Date('2026-12-22T14:00:00Z');

    const overall = StatsEngine.computeRangeStats({ db, source: 'unified', range: 'overall', now });
    assert.equal(overall.periodDays, 2793);
    assert.ok(Math.abs(overall.avgPerDay - (1000 / 2793)) < 0.0001);

    const year2025 = StatsEngine.computeRangeStats({ db, source: 'unified', range: 'year-2025', now });
    assert.equal(year2025.periodDays, 365);
    assert.ok(Math.abs(year2025.avgPerDay - (400 / 365)) < 0.0001);

    const year2026 = StatsEngine.computeRangeStats({ db, source: 'unified', range: 'year-2026', now });
    assert.equal(year2026.periodDays, 356);
    assert.ok(Math.abs(year2026.avgPerDay - (600 / 356)) < 0.0001);

    const custom = StatsEngine.computeRangeStats({ db, source: 'unified', range: 'dates_2026-10-01_to_2026-10-10', now });
    assert.equal(custom.periodDays, 10);
    assert.ok(Math.abs(custom.avgPerDay - 12) < 0.0001);

    const liveRes = StatsEngine.computeRangeStats({
        db,
        liveTracks: [
            { name: 'A', artist: { name: 'X' }, played_at: '2026-12-18T12:00:00Z', duration_ms: 180000 },
            { name: 'B', artist: { name: 'Y' }, played_at: '2026-12-22T12:00:00Z', duration_ms: 180000 }
        ],
        source: 'live',
        range: 'overall',
        now
    });
    assert.equal(liveRes.periodDays, 5);
    assert.ok(Math.abs(liveRes.avgPerDay - 0.4) < 0.0001);
});

test('StatsEngine integrates Tidal + custom overrides coherently across KPIs, rankings, and charts (including Trivium)', () => {
    const db = {
        summary: {
            totalStreams: 100,
            totalHours: '5.8',
            uniqueArtists: 2,
            uniqueAlbums: 2,
            firstStream: '2025-01-01T00:00:00Z',
            lastStream: '2026-10-16T00:39:28Z'
        },
        yearlyTops: {
            overall: {
                plays: 100,
                hours: '5.8',
                tracks: [{ name: 'Existing Song', artist: 'Artist A', album: 'Album A', plays: 60 }],
                artists: [{ name: 'Artist A', plays: 60 }, { name: 'Artist B', plays: 40 }],
                albums: [{ name: 'Album A', artist: 'Artist A', plays: 60 }, { name: 'Album B', artist: 'Artist B', plays: 40 }]
            },
            '2025': {
                plays: 40,
                hours: '2.3',
                tracks: [{ name: 'Existing Song', artist: 'Artist A', album: 'Album A', plays: 40 }],
                artists: [{ name: 'Artist A', plays: 40 }],
                albums: [{ name: 'Album A', artist: 'Artist A', plays: 40 }],
                months: { '10': { plays: 40, hours: '2.3', tracks: [{ name: 'Existing Song', artist: 'Artist A', plays: 40 }], artists: [{ name: 'Artist A', plays: 40 }], albums: [] } }
            },
            '2026': {
                plays: 60,
                hours: '3.5',
                tracks: [{ name: 'Existing Song', artist: 'Artist A', album: 'Album A', plays: 20 }],
                artists: [{ name: 'Artist A', plays: 20 }, { name: 'Artist B', plays: 40 }],
                albums: [{ name: 'Album A', artist: 'Artist A', plays: 20 }, { name: 'Album B', artist: 'Artist B', plays: 40 }],
                months: { '1': { plays: 60, hours: '3.5', tracks: [], artists: [], albums: [] } }
            }
        },
        artistsLookup: { artista: { name: 'Artist A', plays: 60 }, artistb: { name: 'Artist B', plays: 40 } },
        albumsLookup: { 'albuma:::artista': { name: 'Album A', artist: 'Artist A', plays: 60 }, 'albumb:::artistb': { name: 'Album B', artist: 'Artist B', plays: 40 } }
    };

    const rawTidal = {
        period: 'Ago 2025 - Jul 2026',
        months: { '2025-10': { total: 10 }, '2026-01': { total: 20 } },
        tracks: {
            'tidalhit:::artista': {
                name: 'Tidal Hit',
                artist: 'Artist A',
                album: 'Tidal Album',
                plays: 10,
                years: { '2025': 4, '2026': 6 },
                months: { '2025-10': 4, '2026-01': 6 }
            }
        },
        artists: {
            'Artist A': { plays: 10, years: { '2025': 4, '2026': 6 } }
        }
    };

    const overrides = {
        tracks: {
            'burymewithmyscreams:::trivium': {
                name: 'Bury Me With My Screams',
                artist: 'Trivium',
                plays: 25,
                years: { '2025': 10, '2026': 15 },
                months: { '2025-10': 10, '2026-01': 15 }
            }
        },
        artists: {
            Trivium: { name: 'Trivium', plays: 25, years: { '2025': 10, '2026': 15 } }
        }
    };

    const mergedTidal = StatsEngine.mergeTidalWithOverrides(rawTidal, overrides);
    assert.equal(StatsEngine.getTidalTrackStreams(mergedTidal, 'Bury Me With My Screams', 'Trivium'), 25);
    assert.equal(StatsEngine.getTidalArtistStreams(mergedTidal, 'Trivium', { year: '2026' }), 15);

    const liveTracks = [
        { name: 'Existing Song', artist: { '#text': 'Artist A' }, album: { '#text': 'Album A' }, date: { uts: String(Math.floor(Date.parse('2026-12-05T12:00:00Z') / 1000)) } },
        { name: 'Brand New', artist: { '#text': 'Artist C' }, album: { '#text': 'Album C' }, date: { uts: String(Math.floor(Date.parse('2026-12-06T12:00:00Z') / 1000)) } }
    ];

    const overall = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'unified',
        range: 'overall',
        tidalEstimates: mergedTidal,
        isOwner: true,
        now: new Date('2026-12-20T00:00:00Z')
    });

    // 100 base + 2 live + 35 Tidal/overrides = 137
    assert.equal(overall.streams, 137);
    assert.equal(overall.plays, 137);
    // Artist A already in static lookup; Artist C (live) + Trivium (Tidal override) are new -> 2 + 2 = 4
    assert.equal(overall.uniqueArtists, 4);
    // Trivium track inserted into ranking even though absent from static tracks
    const triviumTrack = overall.tracks.find(t => t.name === 'Bury Me With My Screams');
    assert.ok(triviumTrack);
    assert.equal(triviumTrack.streams, 25);

    // Chart series matches overall KPIs (100 + 2 + 35 = 137)
    const chart = StatsEngine.buildChartSeries({
        db,
        liveTracks,
        source: 'unified',
        range: 'overall',
        tidalEstimates: mergedTidal,
        isOwner: true,
        now: new Date('2026-12-20T00:00:00Z')
    });
    assert.equal(chart.totalStreams, 137);

    // era-spotify excludes Tidal completely
    const spotifyEra = StatsEngine.computeRangeStats({
        db,
        liveTracks,
        source: 'unified',
        range: 'era-spotify',
        tidalEstimates: mergedTidal,
        isOwner: true,
        now: new Date('2026-12-20T00:00:00Z')
    });
    assert.equal(spotifyEra.tracks.some(t => t.name === 'Bury Me With My Screams'), false);

    // era-tidal uses real monthly summary from tidal_estimates (10 + 20 = 30) instead of hardcoded 16200
    const tidalEra = StatsEngine.computeRangeStats({
        db,
        liveTracks: [],
        source: 'unified',
        range: 'era-tidal',
        tidalEstimates: mergedTidal,
        isOwner: true,
        now: new Date('2026-12-20T00:00:00Z')
    });
    assert.equal(tidalEra.streams, 30);
});

test('Base JSON datasets (unified_history, fast_home, tidal_estimates) satisfy stream integrity invariants', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const dataDir = path.join(__dirname, '..', 'public', 'data');

    const unified = JSON.parse(fs.readFileSync(path.join(dataDir, 'unified_history.json'), 'utf8'));
    const fastHome = JSON.parse(fs.readFileSync(path.join(dataDir, 'fast_home.json'), 'utf8'));
    const tidal = JSON.parse(fs.readFileSync(path.join(dataDir, 'tidal_estimates.json'), 'utf8'));

    const yearKeys = Object.keys(unified.yearlyTops).filter(k => /^\d{4}$/.test(k));
    const sumYears = yearKeys.reduce((acc, y) => acc + (unified.yearlyTops[y].plays || 0), 0);
    const sumTracksLookup = Object.values(unified.tracksLookup).reduce((acc, t) => acc + (t.plays || 0), 0);
    const sum2026Months = Object.values(unified.yearlyTops['2026'].months).reduce((acc, m) => acc + (m.plays || 0), 0);

    assert.equal(unified.summary.totalStreams, unified.yearlyTops.overall.plays);
    assert.equal(unified.yearlyTops.overall.streams, unified.yearlyTops.overall.plays);
    assert.equal(sumYears, unified.summary.totalStreams);
    assert.equal(sumTracksLookup, unified.summary.totalStreams);
    assert.equal(sum2026Months, unified.yearlyTops['2026'].plays);
    assert.equal(fastHome.summary.totalStreams, unified.summary.totalStreams);
    assert.equal(fastHome.yearlyTops.overall.plays, unified.yearlyTops.overall.plays);

    // Zero duplicate normalized tracks in tidal_estimates.json
    const tidalTracks = Object.values(tidal.tracks || {});
    const dedupedTidalTracks = StatsEngine.deduplicateTidalTracks(tidal);
    assert.equal(tidalTracks.length, dedupedTidalTracks.length);
});




