#!/usr/bin/env node
'use strict';

require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const StatsEngine = require('../public/stats-engine');

const DATA_DIR = path.join(__dirname, '..', 'public', 'data');
const UNIFIED_PATH = path.join(DATA_DIR, 'unified_history.json');
const FAST_HOME_PATH = path.join(DATA_DIR, 'fast_home.json');
const INSIGHTS_PATH = path.join(DATA_DIR, 'insights.json');
const TIDAL_PATH = path.join(DATA_DIR, 'tidal_estimates.json');

const SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || 'https://znbihwazambtwjwizmsn.supabase.co';
const USER_ID = process.env.LASTFM_OWNER_USER || 'Vrak_23';

function getAnonKeyFromApp() {
    if (process.env.SUPABASE_ANON_KEY) return process.env.SUPABASE_ANON_KEY;
    const appPath = path.join(__dirname, '..', 'public', 'app.js');
    if (fs.existsSync(appPath)) {
        const match = fs.readFileSync(appPath, 'utf8').match(/SUPABASE_ANON_KEY\s*=\s*'([^']+)'/);
        if (match) return match[1];
    }
    return '';
}

async function fetchAllSupabaseListens(fromIso = null, toIso = null) {
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY || getAnonKeyFromApp();
    if (!key) throw new Error('No Supabase API key found.');

    const all = [];
    const pageSize = 1000;
    for (let page = 0; page < 50; page++) {
        const params = new URLSearchParams({
            select: 'played_at,track_name,artist_name,album_name,duration_ms,spotify_track_id,image_url',
            user_id: `eq.${USER_ID}`,
            order: 'played_at.asc',
            limit: String(pageSize),
            offset: String(page * pageSize)
        });
        let url = `${SUPABASE_URL}/rest/v1/spotitracker_listens?${params.toString()}`;
        if (fromIso) url += `&played_at=gt.${encodeURIComponent(fromIso)}`;
        if (toIso) url += `&played_at=lt.${encodeURIComponent(toIso)}`;

        const res = await fetch(url, {
            headers: { apikey: key, Authorization: `Bearer ${key}` }
        });
        if (!res.ok) throw new Error(`Supabase HTTP ${res.status}: ${await res.text()}`);
        const batch = await res.json();
        if (!Array.isArray(batch) || batch.length === 0) break;
        all.push(...batch);
        if (batch.length < pageSize) break;
    }
    return all;
}

function mergeListensIntoUnified(db, rawListens) {
    const deduped = StatsEngine.dedupeListenEvents(
        (rawListens || []).map(r => ({
            name: r.track_name,
            artist: { name: r.artist_name },
            album: { '#text': r.album_name || '' },
            played_at: r.played_at,
            date: { uts: String(Math.floor(Date.parse(r.played_at) / 1000)) },
            duration_ms: Number(r.duration_ms || 0),
            spotify_track_id: r.spotify_track_id || null,
            image_url: r.image_url || null
        })),
        60
    );

    if (deduped.length === 0) return { mergedCount: 0, latestIso: db?.summary?.lastStream || null };

    // Sort oldest -> newest for chronological summary.lastStream advancement
    const chrono = deduped.slice().sort((a, b) => StatsEngine.extractTimestampMs(a) - StatsEngine.extractTimestampMs(b));
    let totalMsAdded = 0;

    for (const item of chrono) {
        const ms = StatsEngine.extractTimestampMs(item);
        const d = new Date(ms);
        const y = String(d.getFullYear());
        const m = String(d.getMonth() + 1);
        const ym = `${y}-${m.padStart(2, '0')}`;
        const name = item.name;
        const artist = item.artist?.name || '';
        const album = item.album?.['#text'] || '';
        const durMs = Number(item.duration_ms || 0) > 0 ? Number(item.duration_ms) : 210000;
        totalMsAdded += durMs;

        // Ensure year and month buckets
        db.yearlyTops = db.yearlyTops || {};
        if (!db.yearlyTops[y]) {
            db.yearlyTops[y] = { plays: 0, hours: '0.0', tracks: [], artists: [], albums: [], months: {} };
        }
        const yObj = db.yearlyTops[y];
        yObj.plays = (yObj.plays || 0) + 1;
        yObj.hours = (parseFloat(yObj.hours || 0) + (durMs / 3600000)).toFixed(1);
        yObj.months = yObj.months || {};
        if (!yObj.months[m]) {
            yObj.months[m] = { plays: 0, hours: '0.0', tracks: [], artists: [], albums: [] };
        }
        const mObj = yObj.months[m];
        mObj.plays = (mObj.plays || 0) + 1;
        mObj.hours = (parseFloat(mObj.hours || 0) + (durMs / 3600000)).toFixed(1);

        const bumpList = (arr, matcher, template) => {
            const idx = arr.findIndex(matcher);
            if (idx >= 0) arr[idx].plays = (arr[idx].plays || 0) + 1;
            else arr.push({ ...template, plays: 1 });
            arr.sort((a, b) => b.plays - a.plays);
        };

        const tk = `${StatsEngine.normalizeTextKey(name)}:::${StatsEngine.normalizeTextKey(artist)}`;
        const ak = StatsEngine.normalizeTextKey(artist);
        const alk = `${StatsEngine.normalizeTextKey(album)}:::${StatsEngine.normalizeTextKey(artist)}`;

        bumpList(mObj.tracks, t => `${StatsEngine.normalizeTextKey(t.name)}:::${StatsEngine.normalizeTextKey(t.artist)}` === tk, { name, artist, album, uri: item.spotify_track_id ? `spotify:track:${item.spotify_track_id}` : null });
        bumpList(mObj.artists, a => StatsEngine.normalizeTextKey(a.name) === ak, { name: artist });
        if (album) bumpList(mObj.albums, al => `${StatsEngine.normalizeTextKey(al.name)}:::${StatsEngine.normalizeTextKey(al.artist)}` === alk, { name: album, artist });

        bumpList(yObj.tracks, t => `${StatsEngine.normalizeTextKey(t.name)}:::${StatsEngine.normalizeTextKey(t.artist)}` === tk, { name, artist, album, uri: item.spotify_track_id ? `spotify:track:${item.spotify_track_id}` : null });
        bumpList(yObj.artists, a => StatsEngine.normalizeTextKey(a.name) === ak, { name: artist });
        if (album) bumpList(yObj.albums, al => `${StatsEngine.normalizeTextKey(al.name)}:::${StatsEngine.normalizeTextKey(al.artist)}` === alk, { name: album, artist });

        if (db.yearlyTops.overall) {
            db.yearlyTops.overall.plays = (db.yearlyTops.overall.plays || 0) + 1;
            bumpList(db.yearlyTops.overall.tracks, t => `${StatsEngine.normalizeTextKey(t.name)}:::${StatsEngine.normalizeTextKey(t.artist)}` === tk, { name, artist, album, uri: null });
            bumpList(db.yearlyTops.overall.artists, a => StatsEngine.normalizeTextKey(a.name) === ak, { name: artist });
            if (album) bumpList(db.yearlyTops.overall.albums, al => `${StatsEngine.normalizeTextKey(al.name)}:::${StatsEngine.normalizeTextKey(al.artist)}` === alk, { name: album, artist });
        }

        // Update lookups
        db.tracksLookup = db.tracksLookup || {};
        const tl = db.tracksLookup[tk] || (db.tracksLookup[tk] = { name, artist, album, uri: item.spotify_track_id ? `spotify:track:${item.spotify_track_id}` : null, plays: 0, ms: 0, skips: 0, first: item.played_at, last: item.played_at, years: {}, months: {} });
        tl.plays += 1;
        tl.ms = (tl.ms || 0) + durMs;
        tl.last = item.played_at;
        tl.years[y] = (tl.years[y] || 0) + 1;
        tl.months[ym] = (tl.months[ym] || 0) + 1;

        db.artistsLookup = db.artistsLookup || {};
        const alLookup = db.artistsLookup[ak] || (db.artistsLookup[ak] = { name: artist, plays: 0, ms: 0, first: item.played_at, last: item.played_at, years: {}, months: {} });
        alLookup.plays += 1;
        alLookup.ms = (alLookup.ms || 0) + durMs;
        alLookup.last = item.played_at;
        alLookup.years[y] = (alLookup.years[y] || 0) + 1;
        alLookup.months[ym] = (alLookup.months[ym] || 0) + 1;

        if (album) {
            db.albumsLookup = db.albumsLookup || {};
            const albLookup = db.albumsLookup[alk] || (db.albumsLookup[alk] = { name: album, artist, plays: 0, ms: 0, first: item.played_at, last: item.played_at, years: {}, months: {} });
            albLookup.plays += 1;
            albLookup.ms = (albLookup.ms || 0) + durMs;
            albLookup.last = item.played_at;
            albLookup.years[y] = (albLookup.years[y] || 0) + 1;
            albLookup.months[ym] = (albLookup.months[ym] || 0) + 1;
        }
    }

    const latestIso = chrono[chrono.length - 1].played_at;
    db.summary = db.summary || {};
    db.summary.validStreams = (db.summary.validStreams || 0) + chrono.length;
    db.summary.totalStreams = db.summary.validStreams;
    db.summary.totalHours = (parseFloat(db.summary.totalHours || 0) + (totalMsAdded / 3600000)).toFixed(1);
    db.summary.totalArtists = Object.keys(db.artistsLookup || {}).length;
    db.summary.totalAlbums = Object.keys(db.albumsLookup || {}).length;
    db.summary.totalTracks = Object.keys(db.tracksLookup || {}).length;
    db.summary.lastStream = latestIso;

    if (db.yearlyTops?.overall) {
        db.yearlyTops.overall.plays = db.summary.validStreams;
        db.yearlyTops.overall.streams = db.summary.validStreams;
        db.yearlyTops.overall.hours = String(db.summary.totalHours);
    }

    // Prepend newest streams to db.recent
    const recentNew = deduped.slice(0, 200).map(r => ({
        name: r.name,
        artist: r.artist?.name || '',
        album: r.album?.['#text'] || '',
        ts: r.played_at,
        ms: r.duration_ms || 0,
        uri: r.spotify_track_id ? `spotify:track:${r.spotify_track_id}` : null
    }));
    db.recent = [...recentNew, ...(db.recent || [])].slice(0, 200);

    return { mergedCount: chrono.length, latestIso };
}

function buildFastHomeSnapshot(db) {
    const outYears = {};
    for (const y of Object.keys(db.yearlyTops || {})) {
        if (/^\d{4}$/.test(y) && Number(y) >= 2026) {
            outYears[y] = db.yearlyTops[y];
        }
    }
    return {
        summary: db.summary,
        yearlyTops: {
            ...outYears,
            overall: {
                plays: db.yearlyTops?.overall?.plays,
                streams: db.yearlyTops?.overall?.streams ?? db.yearlyTops?.overall?.plays,
                hours: db.yearlyTops?.overall?.hours,
                tracks: (db.yearlyTops?.overall?.tracks || []).slice(0, 50),
                artists: (db.yearlyTops?.overall?.artists || []).slice(0, 50),
                albums: (db.yearlyTops?.overall?.albums || []).slice(0, 50)
            }
        }
    };
}

function findOrCreateDriveBackupFolder() {
    const folderQuery = execFileSync('gdrive', ['readonly', 'search', '--name-exact', 'Tune-Tracker Backups', '--json'], { encoding: 'utf8' });
    const found = JSON.parse(folderQuery);
    let folderId = Array.isArray(found) ? found[0]?.id : found?.files?.[0]?.id;
    if (!folderId) {
        execFileSync('gdrive', ['mutate', 'mkdir', 'Tune-Tracker Backups'], { encoding: 'utf8' });
        const retryQuery = execFileSync('gdrive', ['readonly', 'search', '--name-exact', 'Tune-Tracker Backups', '--json'], { encoding: 'utf8' });
        const retryFound = JSON.parse(retryQuery);
        folderId = Array.isArray(retryFound) ? retryFound[0]?.id : retryFound?.files?.[0]?.id;
    }
    return folderId;
}

function uploadSnapshotToGdrive(snapshotFile) {
    const folderId = findOrCreateDriveBackupFolder();
    const out = execFileSync('gdrive', ['mutate', 'upload', snapshotFile, '--parent', folderId], { encoding: 'utf8' }).trim();
    return { folderId, output: out };
}

async function main() {
    const args = new Set(process.argv.slice(2));
    const doCompact = args.has('--compact');
    const doDrive = args.has('--gdrive');
    const dryRun = args.has('--dry-run');

    const db = JSON.parse(fs.readFileSync(UNIFIED_PATH, 'utf8'));
    const cutoffIso = StatsEngine.getDbCutoffIso(db);

    const now = new Date();
    const firstOfCurrentMonthIso = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0)).toISOString();

    if (doCompact) {
        console.log(`Fetching Supabase listens strictly in (${cutoffIso}, ${firstOfCurrentMonthIso})...`);
        const toCompact = await fetchAllSupabaseListens(cutoffIso, firstOfCurrentMonthIso);
        console.log(`Found ${toCompact.length} closed-month listens to compact.`);
        if (toCompact.length > 0 && !dryRun) {
            const { mergedCount, latestIso } = mergeListensIntoUnified(db, toCompact);
            fs.writeFileSync(UNIFIED_PATH, JSON.stringify(db));
            fs.writeFileSync(FAST_HOME_PATH, JSON.stringify(buildFastHomeSnapshot(db)));
            console.log(`Compacted ${mergedCount} listens into unified_history.json (new lastStream=${latestIso}).`);
        }
    }

    const allLive = await fetchAllSupabaseListens();
    console.log(`Total live listens in Supabase: ${allLive.length}`);

    if (doDrive) {
        const tmpFile = `/tmp/tunetracker_full_backup_${new Date().toISOString().slice(0, 10)}.json`;
        const backupPayload = {
            app: 'Tune-Tracker',
            exported_at: new Date().toISOString(),
            summary: db.summary,
            live_listens: allLive,
            insights: fs.existsSync(INSIGHTS_PATH) ? JSON.parse(fs.readFileSync(INSIGHTS_PATH, 'utf8')) : null,
            tidal_estimates: fs.existsSync(TIDAL_PATH) ? JSON.parse(fs.readFileSync(TIDAL_PATH, 'utf8')) : null
        };
        if (dryRun) {
            console.log(`Dry-run: would upload ${tmpFile} (${(Buffer.byteLength(JSON.stringify(backupPayload)) / 1024).toFixed(1)} KB) and unified_history.json to Google Drive.`);
        } else {
            fs.writeFileSync(tmpFile, JSON.stringify(backupPayload));
            const res = uploadSnapshotToGdrive(tmpFile);
            const archiveRes = uploadSnapshotToGdrive(UNIFIED_PATH);
            console.log('Uploaded backup to Google Drive:', res);
            console.log('Uploaded static archive to Google Drive:', archiveRes);
        }
    }
}

if (require.main === module) {
    main().catch(err => {
        console.error(err);
        process.exit(1);
    });
}

module.exports = {
    mergeStreamsIntoUnified: mergeListensIntoUnified,
    mergeListensIntoUnified,
    buildFastHomeSnapshot
};
