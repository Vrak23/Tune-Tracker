const fs = require('fs');
const path = require('path');

const CSV_PATH = process.argv[2] || path.join(process.env.USERPROFILE || '', 'Downloads', 'scrobbles-Vrak_23-1796314997.csv');
const UNIFIED_PATH = path.join(__dirname, '..', 'public', 'data', 'unified_history.json');
const FAST_HOME_PATH = path.join(__dirname, '..', 'public', 'data', 'fast_home.json');

// Rango a fusionar: estrictamente posterior al último stream actual y anterior al registro más antiguo en Supabase
const CUTOFF_AFTER_ISO = '2026-10-16T00:39:28.526Z';
const CUTOFF_BEFORE_ISO = '2026-12-01T11:21:34.979Z';

function parseCsvLine(line) {
    const fields = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (line[i + 1] === '"') {
                    current += '"';
                    i++;
                } else {
                    inQuotes = false;
                }
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            fields.push(current);
            current = '';
        } else {
            current += ch;
        }
    }
    fields.push(current);
    return fields;
}

function stripKey(s) {
    return (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function norm(s) {
    return (s || '').trim().toLowerCase();
}

function main() {
    if (!fs.existsSync(CSV_PATH)) {
        console.error('No se encontró el CSV en:', CSV_PATH);
        process.exit(1);
    }

    const u = JSON.parse(fs.readFileSync(UNIFIED_PATH, 'utf8'));
    const fastHome = JSON.parse(fs.readFileSync(FAST_HOME_PATH, 'utf8'));

    const afterMs = new Date(CUTOFF_AFTER_ISO).getTime();
    const beforeMs = new Date(CUTOFF_BEFORE_ISO).getTime();

    const rawCsv = fs.readFileSync(CSV_PATH, 'utf8');
    const lines = rawCsv.trim().split(/\r?\n/);
    const header = parseCsvLine(lines[0]);
    const idxUts = header.indexOf('uts');
    const idxArtist = header.indexOf('artist');
    const idxAlbum = header.indexOf('album');
    const idxTrack = header.indexOf('track');

    const rows = [];
    for (let i = 1; i < lines.length; i++) {
        if (!lines[i]) continue;
        const cols = parseCsvLine(lines[i]);
        const uts = parseInt(cols[idxUts], 10);
        if (!Number.isFinite(uts)) continue;
        const msTime = uts * 1000;
        if (msTime <= afterMs || msTime >= beforeMs) continue;

        const artist = (cols[idxArtist] || '').trim();
        const album = (cols[idxAlbum] || '').trim();
        const track = (cols[idxTrack] || '').trim();
        if (!artist || !track) continue;

        rows.push({
            uts,
            ts: new Date(msTime).toISOString(),
            artist,
            album,
            track
        });
    }

    // Orden cronológico ascendente
    rows.sort((a, b) => a.uts - b.uts);
    console.log(`Scrobbles válidos a fusionar (${CUTOFF_AFTER_ISO} -> ${CUTOFF_BEFORE_ISO}): ${rows.length}`);

    if (rows.length === 0) {
        console.log('No hay scrobbles nuevos en el rango especificado.');
        return;
    }

    const tracksLookup = u.tracksLookup || {};
    const artistsLookup = u.artistsLookup || {};
    const albumsLookup = u.albumsLookup || {};

    // Mapas de claves normalizadas para emparejar entradas existentes
    const trackStripMap = new Map();
    Object.keys(tracksLookup).forEach(k => trackStripMap.set(stripKey(k), k));

    const artistStripMap = new Map();
    Object.keys(artistsLookup).forEach(k => artistStripMap.set(stripKey(k), k));

    const albumStripMap = new Map();
    Object.keys(albumsLookup).forEach(k => albumStripMap.set(stripKey(k), k));

    let addedMsTotal = 0;

    for (const r of rows) {
        const d = new Date(r.uts * 1000);
        const year = r.ts.slice(0, 4);
        const monthKey = r.ts.slice(0, 7); // YYYY-MM

        // 1. Track lookup
        const trStrip = stripKey(`${r.track}:::${r.artist}`);
        let trKey = trackStripMap.get(trStrip);
        if (!trKey) {
            trKey = `${norm(r.track)}:::${norm(r.artist)}`;
            tracksLookup[trKey] = {
                name: r.track,
                artist: r.artist,
                album: r.album || 'Sencillo / Desconocido',
                uri: null,
                plays: 0,
                ms: 0,
                skips: 0,
                first: r.ts,
                last: r.ts,
                years: {},
                months: {},
                platforms: {}
            };
            trackStripMap.set(trStrip, trKey);
        }
        const trEntry = tracksLookup[trKey];
        const avgTrackMs = trEntry.plays > 0 && trEntry.ms > 0
            ? Math.min(Math.max(Math.round(trEntry.ms / trEntry.plays), 60000), 600000)
            : 210000;

        trEntry.plays = (trEntry.plays || 0) + 1;
        trEntry.ms = (trEntry.ms || 0) + avgTrackMs;
        addedMsTotal += avgTrackMs;
        if (!trEntry.first || r.ts < trEntry.first) trEntry.first = r.ts;
        if (!trEntry.last || r.ts > trEntry.last) trEntry.last = r.ts;
        trEntry.years = trEntry.years || {};
        trEntry.years[year] = (trEntry.years[year] || 0) + 1;
        trEntry.months = trEntry.months || {};
        trEntry.months[monthKey] = (trEntry.months[monthKey] || 0) + 1;
        trEntry.platforms = trEntry.platforms || {};
        trEntry.platforms['Last.fm (CSV)'] = (trEntry.platforms['Last.fm (CSV)'] || 0) + 1;

        // 2. Artist lookup
        const artStrip = stripKey(r.artist);
        let artKey = artistStripMap.get(artStrip);
        if (!artKey) {
            artKey = norm(r.artist);
            artistsLookup[artKey] = {
                name: r.artist,
                plays: 0,
                ms: 0,
                first: r.ts,
                last: r.ts,
                years: {},
                months: {},
                tracks: []
            };
            artistStripMap.set(artStrip, artKey);
        }
        const artEntry = artistsLookup[artKey];
        artEntry.plays = (artEntry.plays || 0) + 1;
        artEntry.ms = (artEntry.ms || 0) + avgTrackMs;
        if (!artEntry.first || r.ts < artEntry.first) artEntry.first = r.ts;
        if (!artEntry.last || r.ts > artEntry.last) artEntry.last = r.ts;
        artEntry.years = artEntry.years || {};
        artEntry.years[year] = (artEntry.years[year] || 0) + 1;
        artEntry.months = artEntry.months || {};
        artEntry.months[monthKey] = (artEntry.months[monthKey] || 0) + 1;
        if (Array.isArray(artEntry.tracks)) {
            const subTrack = artEntry.tracks.find(x => stripKey(x.name) === stripKey(r.track));
            if (subTrack) {
                subTrack.plays = (subTrack.plays || 0) + 1;
            } else {
                artEntry.tracks.push({
                    name: trEntry.name,
                    plays: 1,
                    album: trEntry.album,
                    uri: trEntry.uri || null,
                    gap: 0
                });
            }
            artEntry.tracks.sort((a, b) => (b.plays || 0) - (a.plays || 0));
        }

        // 3. Album lookup
        const albumName = r.album || trEntry.album;
        if (albumName && albumName !== 'Sencillo / Desconocido') {
            const albStrip = stripKey(`${albumName}:::${r.artist}`);
            let albKey = albumStripMap.get(albStrip);
            if (!albKey) {
                albKey = `${norm(albumName)}:::${norm(r.artist)}`;
                albumsLookup[albKey] = {
                    name: albumName,
                    artist: r.artist,
                    plays: 0,
                    ms: 0,
                    first: r.ts,
                    last: r.ts,
                    years: {},
                    months: {},
                    tracks: []
                };
                albumStripMap.set(albStrip, albKey);
            }
            const albEntry = albumsLookup[albKey];
            albEntry.plays = (albEntry.plays || 0) + 1;
            albEntry.ms = (albEntry.ms || 0) + avgTrackMs;
            if (!albEntry.first || r.ts < albEntry.first) albEntry.first = r.ts;
            if (!albEntry.last || r.ts > albEntry.last) albEntry.last = r.ts;
            albEntry.years = albEntry.years || {};
            albEntry.years[year] = (albEntry.years[year] || 0) + 1;
            albEntry.months = albEntry.months || {};
            albEntry.months[monthKey] = (albEntry.months[monthKey] || 0) + 1;
            if (Array.isArray(albEntry.tracks)) {
                const subTrack = albEntry.tracks.find(x => stripKey(x.name) === stripKey(r.track));
                if (subTrack) {
                    subTrack.plays = (subTrack.plays || 0) + 1;
                } else {
                    albEntry.tracks.push({
                        name: trEntry.name,
                        plays: 1,
                        uri: trEntry.uri || null,
                        gap: 0
                    });
                }
                albEntry.tracks.sort((a, b) => (b.plays || 0) - (a.plays || 0));
            }
        }

        // 4. Insights (hábitos UTC-5)
        if (u.insights && u.insights.habits) {
            const localHour = (d.getUTCHours() - 5 + 24) % 24;
            if (Array.isArray(u.insights.habits.hourly)) {
                u.insights.habits.hourly[localHour] = (u.insights.habits.hourly[localHour] || 0) + 1;
            }
            const localDate = new Date(d.getTime() - (5 * 60 * 60 * 1000));
            const dayOfWeek = localDate.getUTCDay();
            if (Array.isArray(u.insights.habits.weekday)) {
                u.insights.habits.weekday[dayOfWeek] = (u.insights.habits.weekday[dayOfWeek] || 0) + 1;
            }
        }
    }

    if (u.insights?.habits) {
        const h = u.insights.habits.hourly || [];
        const w = u.insights.habits.weekday || [];
        const names = u.insights.habits.weekdayNames || ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
        if (h.length > 0) u.insights.habits.peakHour = h.indexOf(Math.max(...h));
        if (w.length > 0) u.insights.habits.peakWeekday = names[w.indexOf(Math.max(...w))];
    }

    // Reconstruir yearlyTops['2026'] y meses afectados (10, 11, 12)
    const y2026 = u.yearlyTops['2026'];
    y2026.plays = (y2026.plays || 0) + rows.length;
    y2026.hours = Number(((parseFloat(y2026.hours || 0)) + (addedMsTotal / 3600000)).toFixed(1));

    y2026.tracks = Object.values(tracksLookup)
        .filter(t => (t.years?.['2026'] || 0) > 0)
        .sort((a, b) => (b.years['2026'] - a.years['2026']) || (b.plays - a.plays))
        .slice(0, 300)
        .map(t => ({
            name: t.name,
            artist: t.artist,
            album: t.album,
            plays: t.years['2026'],
            ms: Math.round((t.ms || 0) * ((t.years['2026'] || 0) / Math.max(1, t.plays || 1))),
            uri: t.uri || null
        }));

    y2026.artists = Object.values(artistsLookup)
        .filter(a => (a.years?.['2026'] || 0) > 0)
        .sort((a, b) => (b.years['2026'] - a.years['2026']) || (b.plays - a.plays))
        .slice(0, 300)
        .map(a => ({
            name: a.name,
            plays: a.years['2026'],
            ms: Math.round((a.ms || 0) * ((a.years['2026'] || 0) / Math.max(1, a.plays || 1)))
        }));

    y2026.albums = Object.values(albumsLookup)
        .filter(al => (al.years?.['2026'] || 0) > 0)
        .sort((a, b) => (b.years['2026'] - a.years['2026']) || (b.plays - a.plays))
        .slice(0, 300)
        .map(al => ({
            name: al.name,
            artist: al.artist,
            plays: al.years['2026'],
            ms: Math.round((al.ms || 0) * ((al.years['2026'] || 0) / Math.max(1, al.plays || 1)))
        }));

    // Reconstruir meses 10, 11 y 12 de 2026
    for (const mStr of ['10', '11', '12']) {
        const ym = `2026-${mStr.padStart(2, '0')}`;
        const mTracks = Object.values(tracksLookup)
            .filter(t => (t.months?.[ym] || 0) > 0)
            .sort((a, b) => (b.months[ym] - a.months[ym]) || (b.plays - a.plays))
            .slice(0, 50)
            .map(t => ({
                name: t.name,
                artist: t.artist,
                album: t.album,
                plays: t.months[ym],
                ms: Math.round((t.ms || 0) * (t.months[ym] / Math.max(1, t.plays || 1))),
                uri: t.uri || null
            }));

        const mArtists = Object.values(artistsLookup)
            .filter(a => (a.months?.[ym] || 0) > 0)
            .sort((a, b) => (b.months[ym] - a.months[ym]) || (b.plays - a.plays))
            .slice(0, 50)
            .map(a => ({
                name: a.name,
                plays: a.months[ym],
                ms: Math.round((a.ms || 0) * (a.months[ym] / Math.max(1, a.plays || 1)))
            }));

        const mAlbums = Object.values(albumsLookup)
            .filter(al => (al.months?.[ym] || 0) > 0)
            .sort((a, b) => (b.months[ym] - a.months[ym]) || (b.plays - a.plays))
            .slice(0, 50)
            .map(al => ({
                name: al.name,
                artist: al.artist,
                plays: al.months[ym],
                ms: Math.round((al.ms || 0) * (al.months[ym] / Math.max(1, al.plays || 1)))
            }));

        const monthTotalPlays = Object.values(tracksLookup).reduce((acc, t) => acc + (t.months?.[ym] || 0), 0);
        if (monthTotalPlays > 0) {
            y2026.months[mStr] = {
                plays: monthTotalPlays,
                tracks: mTracks,
                artists: mArtists,
                albums: mAlbums
            };
        }
    }

    // Reconstruir yearlyTops['overall']
    const overall = u.yearlyTops.overall;
    overall.plays = (overall.plays || 0) + rows.length;
    overall.hours = Number(((parseFloat(overall.hours || 0)) + (addedMsTotal / 3600000)).toFixed(1));
    overall.tracks = Object.values(tracksLookup)
        .sort((a, b) => (b.plays || 0) - (a.plays || 0))
        .slice(0, 300)
        .map(t => ({
            name: t.name,
            artist: t.artist,
            album: t.album,
            plays: t.plays,
            ms: t.ms || 0,
            uri: t.uri || null
        }));
    overall.artists = Object.values(artistsLookup)
        .sort((a, b) => (b.plays || 0) - (a.plays || 0))
        .slice(0, 300)
        .map(a => ({
            name: a.name,
            plays: a.plays,
            ms: a.ms || 0
        }));
    overall.albums = Object.values(albumsLookup)
        .sort((a, b) => (b.plays || 0) - (a.plays || 0))
        .slice(0, 300)
        .map(al => ({
            name: al.name,
            artist: al.artist,
            plays: al.plays,
            ms: al.ms || 0
        }));

    // Actualizar summary
    const lastTs = rows[rows.length - 1].ts;
    u.summary.validStreams = (u.summary.validStreams || 0) + rows.length;
    u.summary.totalStreams = u.summary.validStreams;
    u.summary.totalHours = (parseFloat(u.summary.totalHours || 0) + (addedMsTotal / 3600000)).toFixed(1);
    u.summary.totalArtists = Object.keys(artistsLookup).length;
    u.summary.totalAlbums = Object.keys(albumsLookup).length;
    u.summary.totalTracks = Object.keys(tracksLookup).length;
    u.summary.lastStream = lastTs;

    // Sincronizar totales exactos de yearlyTops['overall'] con summary
    overall.plays = u.summary.validStreams;
    overall.streams = u.summary.validStreams;
    overall.hours = String(u.summary.totalHours);

    // Actualizar recent (últimas 100 en orden descendente)
    const newRecent = rows.slice(-100).reverse().map(r => ({
        name: r.track,
        artist: r.artist,
        album: r.album || '',
        ts: r.ts,
        uri: null
    }));
    u.recent = [...newRecent, ...(u.recent || [])].slice(0, 100);

    // Sincronizar fast_home.json
    fastHome.summary = { ...u.summary };
    fastHome.yearlyTops['2026'] = y2026;
    fastHome.yearlyTops.overall = {
        plays: overall.plays,
        hours: overall.hours,
        tracks: overall.tracks.slice(0, 50),
        artists: overall.artists.slice(0, 50),
        albums: overall.albums.slice(0, 50)
    };

    fs.writeFileSync(UNIFIED_PATH, JSON.stringify(u));
    fs.writeFileSync(FAST_HOME_PATH, JSON.stringify(fastHome));

    console.log('Actualizado unified_history.json y fast_home.json:');
    console.log('  validStreams:', u.summary.validStreams);
    console.log('  lastStream:', u.summary.lastStream);
    console.log('  2026 plays:', y2026.plays, '| months:', Object.keys(y2026.months).join(', '));
}

main();
