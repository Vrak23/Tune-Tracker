(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.TuneTrackerStats = factory();
    }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

    const MESES_LARGO = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
    const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const DEFAULT_FALLBACK_MS = 210000; // 3.5 min fallback solo si duration_ms == 0

    function normalizeTextKey(str) {
        return String(str || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
            .replace(/[^\w\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function normalizeAlnumKey(str) {
        return String(str || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]/g, '');
    }

    function pad2(n) {
        return String(n).padStart(2, '0');
    }

    function toLocalIsoDate(date) {
        return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
    }

    function parseIsoParts(isoStr) {
        const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(isoStr || ''));
        if (!m) return null;
        return { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
    }

    function diffDaysInclusive(fromIso, toIso) {
        const a = parseIsoParts(fromIso);
        const b = parseIsoParts(toIso);
        if (!a || !b) return 1;
        const msA = Date.UTC(a.y, a.m - 1, a.d);
        const msB = Date.UTC(b.y, b.m - 1, b.d);
        if (msB < msA) return 1;
        return Math.max(1, Math.round((msB - msA) / 86400000) + 1);
    }

    function computePeriodDays({ range = 'overall', bounds = null, src = 'unified', db = null, liveInRange = [], now = new Date() } = {}) {
        const r = normalizeRangeKey(range);
        const b = bounds || getRangeDateBounds(r, now);
        const todayIso = toLocalIsoDate(now);

        if (r === 'overall') {
            if (src === 'live') {
                let minMs = Infinity;
                for (const t of liveInRange || []) {
                    const ms = extractTimestampMs(t);
                    if (ms > 0 && ms < minMs) minMs = ms;
                }
                if (Number.isFinite(minMs)) {
                    const startIso = toLocalIsoDate(new Date(minMs));
                    return startIso <= todayIso ? diffDaysInclusive(startIso, todayIso) : 1;
                }
                return 1;
            }
            let startIso = '2019-05-01';
            if (db?.yearlyTops && !db.yearlyTops['2019']) {
                const years = Object.keys(db.yearlyTops).filter(k => /^\d{4}$/.test(k)).map(Number).sort((a, c) => a - c);
                if (years.length > 0) startIso = `${years[0]}-01-01`;
            }
            return startIso <= todayIso ? diffDaysInclusive(startIso, todayIso) : 1;
        }

        if (r === 'era-spotify') {
            return diffDaysInclusive('2019-05-01', '2025-08-31');
        }
        if (r === 'era-tidal') {
            const endIso = '2026-07-31' < todayIso ? '2026-07-31' : todayIso;
            return '2025-08-16' <= endIso ? diffDaysInclusive('2025-08-16', endIso) : 1;
        }
        if (r === 'era-live') {
            return '2025-08-01' <= todayIso ? diffDaysInclusive('2025-08-01', todayIso) : 1;
        }
        if (r.startsWith('year-')) {
            const y = b.year || String(now.getFullYear());
            const startIso = (y === '2019' && src !== 'live') ? '2019-05-01' : `${y}-01-01`;
            const yearEnd = `${y}-12-31`;
            const endIso = yearEnd < todayIso ? yearEnd : todayIso;
            return startIso <= endIso ? diffDaysInclusive(startIso, endIso) : 1;
        }

        let startIso = b.fromD || todayIso;
        let rawEndIso = b.toD || todayIso;
        if (startIso > rawEndIso) {
            const tmp = startIso;
            startIso = rawEndIso;
            rawEndIso = tmp;
        }
        const endIso = rawEndIso < todayIso ? rawEndIso : todayIso;
        return startIso <= endIso ? diffDaysInclusive(startIso, endIso) : 1;
    }

    function extractTrackName(item) {
        if (!item) return '';
        return String(item.name || item.track_name || '').trim();
    }

    function extractArtistName(item) {
        if (!item) return '';
        if (typeof item.artist === 'string') return item.artist.trim();
        return String(item.artist?.name || item.artist?.['#text'] || item.artist_name || '').trim();
    }

    function extractAlbumName(item) {
        if (!item) return '';
        if (typeof item.album === 'string') return item.album.trim();
        return String(item.album?.name || item.album?.['#text'] || item.album_name || '').trim();
    }

    function extractImageUrl(item) {
        if (!item) return null;
        if (item.image_url) return item.image_url;
        if (Array.isArray(item.image)) {
            const valid = [...item.image].reverse().find(i => i && i['#text']);
            if (valid) return valid['#text'];
        }
        return null;
    }

    function extractTimestampMs(item) {
        if (!item) return 0;
        if (Number.isFinite(item._tsMs) && item._tsMs > 0) return item._tsMs;
        if (item.played_at) {
            const ms = Date.parse(item.played_at);
            if (Number.isFinite(ms) && ms > 0) return ms;
        }
        const rawUts = item.date?.uts ?? item.uts;
        if (rawUts !== undefined && rawUts !== null && rawUts !== '') {
            const n = Number(rawUts);
            if (Number.isFinite(n) && n > 0) {
                return n < 1e12 ? n * 1000 : n;
            }
        }
        if (item.date?.['#text']) {
            const ms = Date.parse(item.date['#text']);
            if (Number.isFinite(ms) && ms > 0) return ms;
        }
        return 0;
    }

    function computeDedupWindowSec(durAms, durBms, maxWindowSec = 60) {
        const single = (durMs) => {
            const dSec = Math.floor(Number(durMs || 0) / 1000);
            if (dSec > 0 && dSec < 60) {
                return Math.min(maxWindowSec, Math.max(25, dSec - 5));
            }
            return Math.min(maxWindowSec, Math.max(35, Math.floor((dSec || 120) * 0.5)));
        };
        return Math.min(single(durAms), single(durBms));
    }

    function dedupeListenEvents(tracks, windowSec = 60) {
        if (!Array.isArray(tracks) || tracks.length === 0) return [];
        const nowPlaying = [];
        const dated = [];

        for (const t of tracks) {
            if (!t) continue;
            if (t['@attr']?.nowplaying === 'true') {
                if (nowPlaying.length === 0) nowPlaying.push(t);
                continue;
            }
            const tsMs = extractTimestampMs(t);
            if (tsMs > 0) dated.push({ t, uts: Math.floor(tsMs / 1000) });
        }

        dated.sort((a, b) => a.uts - b.uts);
        const lastSeenByTrack = new Map();
        const kept = [];

        for (const { t, uts } of dated) {
            const key = `${normalizeAlnumKey(extractTrackName(t))}:::${normalizeAlnumKey(extractArtistName(t))}`;
            const prev = lastSeenByTrack.get(key);
            const durMs = Number(t.duration_ms || 0);
            const effectiveWindow = computeDedupWindowSec(durMs, prev?.durMs || 0, windowSec);
            if (prev !== undefined && (uts - prev.uts) <= effectiveWindow) {
                continue;
            }
            lastSeenByTrack.set(key, { uts, durMs });
            kept.push(t);
        }

        kept.sort((a, b) => extractTimestampMs(b) - extractTimestampMs(a));
        return [...nowPlaying, ...kept];
    }

    function getDbCutoffIso(db) {
        const raw = db?.summary?.lastStream;
        if (typeof raw === 'string' && raw.trim() && Number.isFinite(Date.parse(raw))) {
            return raw.trim();
        }
        return '2026-10-16T00:39:28.526Z';
    }

    function filterLiveTracksAfterCutoff(liveTracks, cutoffIso) {
        if (!Array.isArray(liveTracks) || liveTracks.length === 0) return [];
        const cutoffMs = Date.parse(cutoffIso || '2026-10-16T00:39:28.526Z') || 0;
        return liveTracks.filter(t => {
            if (!t || t['@attr']?.nowplaying === 'true') return false;
            const ms = extractTimestampMs(t);
            return ms > cutoffMs;
        });
    }

    function normalizeSource(source) {
        if (source === 'lastfm' || source === 'live' || source === 'supabase') return 'live';
        if (source === 'spotify') return 'spotify';
        return 'unified';
    }

    function normalizeRangeKey(range) {
        if (!range) return 'overall';
        if (range === '7day') return 'this-week';
        if (range === '1month') return 'last-month';
        if (range === '6month') return 'last-6-months';
        if (range === 'era-lastfm') return 'era-live';
        return range;
    }

    function getAvailableYears(db, liveTracks = [], now = new Date()) {
        const yearSet = new Set();
        const currentYear = now.getFullYear();
        for (let y = 2019; y <= currentYear; y++) {
            yearSet.add(String(y));
        }
        if (db?.yearlyTops) {
            Object.keys(db.yearlyTops).forEach(k => {
                if (/^\d{4}$/.test(k)) yearSet.add(k);
            });
        }
        for (const t of liveTracks || []) {
            const ms = extractTimestampMs(t);
            if (ms > 0) {
                yearSet.add(String(new Date(ms).getFullYear()));
            }
        }
        return Array.from(yearSet).sort((a, b) => Number(b) - Number(a));
    }

    function getThisWeekBounds(now = new Date()) {
        const dayOfWeek = (now.getDay() + 6) % 7; // 0=Lun..6=Dom
        const monday = new Date(now);
        monday.setDate(now.getDate() - dayOfWeek);
        monday.setHours(0, 0, 0, 0);
        const sunday = new Date(monday);
        sunday.setDate(monday.getDate() + 6);
        sunday.setHours(23, 59, 59, 999);
        return {
            fromD: toLocalIsoDate(monday),
            toD: toLocalIsoDate(sunday),
            fromMs: monday.getTime(),
            toMs: sunday.getTime()
        };
    }

    function getLastMonthBounds(now = new Date()) {
        const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        const prevY = String(prevMonthDate.getFullYear());
        const prevM = String(prevMonthDate.getMonth() + 1);
        const ym = `${prevY}-${pad2(prevM)}`;
        const lastDay = new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth() + 1, 0).getDate();
        const start = new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth(), 1, 0, 0, 0, 0);
        const end = new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth(), lastDay, 23, 59, 59, 999);
        return {
            prevY,
            prevM,
            ym,
            fromD: `${ym}-01`,
            toD: `${ym}-${pad2(lastDay)}`,
            fromMs: start.getTime(),
            toMs: end.getTime()
        };
    }

    function getLast6MonthsBounds(now = new Date()) {
        const sixMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 5, 1, 0, 0, 0, 0);
        const lastDay = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
        const end = new Date(now.getFullYear(), now.getMonth(), lastDay, 23, 59, 59, 999);
        return {
            fromD: toLocalIsoDate(sixMonthsAgo),
            toD: toLocalIsoDate(end),
            fromMs: sixMonthsAgo.getTime(),
            toMs: end.getTime()
        };
    }

    function getRangeDateBounds(rangeKey, now = new Date()) {
        const r = normalizeRangeKey(rangeKey);
        const curY = now.getFullYear();
        const curM = now.getMonth() + 1;

        if (r === 'this-week') {
            return { ...getThisWeekBounds(now), kind: 'short' };
        }
        if (r === '4weeks') {
            const start = new Date(now.getTime() - 28 * 86400000);
            start.setHours(0, 0, 0, 0);
            const end = new Date(now);
            end.setHours(23, 59, 59, 999);
            return {
                fromD: toLocalIsoDate(start),
                toD: toLocalIsoDate(end),
                fromMs: start.getTime(),
                toMs: end.getTime(),
                kind: 'short'
            };
        }
        if (r === 'last-month') {
            return { ...getLastMonthBounds(now), kind: 'month' };
        }
        if (r === 'current-month') {
            const lastDay = new Date(curY, curM, 0).getDate();
            const start = new Date(curY, curM - 1, 1, 0, 0, 0, 0);
            const end = new Date(curY, curM - 1, lastDay, 23, 59, 59, 999);
            return {
                fromD: `${curY}-${pad2(curM)}-01`,
                toD: `${curY}-${pad2(curM)}-${pad2(lastDay)}`,
                fromMs: start.getTime(),
                toMs: end.getTime(),
                year: String(curY),
                month: String(curM),
                kind: 'month'
            };
        }
        if (r === 'last-6-months') {
            return { ...getLast6MonthsBounds(now), kind: 'range' };
        }
        if (r.startsWith('year-')) {
            const y = parseInt(r.replace('year-', ''), 10) || curY;
            const start = new Date(y, 0, 1, 0, 0, 0, 0);
            const end = new Date(y, 11, 31, 23, 59, 59, 999);
            return {
                fromD: `${y}-01-01`,
                toD: `${y}-12-31`,
                fromMs: start.getTime(),
                toMs: end.getTime(),
                year: String(y),
                kind: 'year'
            };
        }
        if (r.startsWith('month-')) {
            const parts = r.split('-');
            const y = parseInt(parts[1], 10) || curY;
            const m = parseInt(parts[2], 10) || curM;
            const lastDay = new Date(y, m, 0).getDate();
            const start = new Date(y, m - 1, 1, 0, 0, 0, 0);
            const end = new Date(y, m - 1, lastDay, 23, 59, 59, 999);
            return {
                fromD: `${y}-${pad2(m)}-01`,
                toD: `${y}-${pad2(m)}-${pad2(lastDay)}`,
                fromMs: start.getTime(),
                toMs: end.getTime(),
                year: String(y),
                month: String(m),
                kind: 'month'
            };
        }
        if (r.startsWith('dates_')) {
            const [fromD, toD] = r.replace('dates_', '').split('_to_');
            const [fy, fm, fd] = (fromD || '2019-05-01').split('-').map(Number);
            const [ty, tm, td] = (toD || toLocalIsoDate(now)).split('-').map(Number);
            const start = new Date(fy, (fm || 1) - 1, fd || 1, 0, 0, 0, 0);
            const end = new Date(ty, (tm || 12) - 1, td || 31, 23, 59, 59, 999);
            return {
                fromD,
                toD,
                fromMs: start.getTime(),
                toMs: end.getTime(),
                kind: 'custom'
            };
        }
        if (r === 'era-spotify') {
            return {
                fromD: '2019-05-01',
                toD: '2025-08-31',
                fromMs: new Date(2019, 4, 1, 0, 0, 0, 0).getTime(),
                toMs: new Date(2025, 7, 31, 23, 59, 59, 999).getTime(),
                kind: 'era'
            };
        }
        if (r === 'era-tidal') {
            return {
                fromD: '2025-08-16',
                toD: '2026-07-31',
                fromMs: new Date(2025, 7, 16, 0, 0, 0, 0).getTime(),
                toMs: new Date(2026, 6, 31, 23, 59, 59, 999).getTime(),
                kind: 'era'
            };
        }
        if (r === 'era-live') {
            return {
                fromD: '2025-08-01',
                toD: `${curY + 1}-12-31`,
                fromMs: new Date(2025, 7, 1, 0, 0, 0, 0).getTime(),
                toMs: new Date(curY + 1, 11, 31, 23, 59, 59, 999).getTime(),
                kind: 'era'
            };
        }
        return {
            fromD: '2019-05-01',
            toD: `${Math.max(curY, 2026)}-12-31`,
            fromMs: 0,
            toMs: Infinity,
            kind: 'overall'
        };
    }

    function getStaticRangeData(db, fromDateStr, toDateStr) {
        if (!db || !db.yearlyTops) return null;
        const fromYM = (fromDateStr || '2019-05-01').slice(0, 7);
        const toYM = (toDateStr || '2099-12-31').slice(0, 7);

        const trackMap = new Map();
        const artistMap = new Map();
        const albumMap = new Map();
        let totalPlays = 0;
        let totalKnownHours = 0;

        const startYear = parseInt(fromYM.split('-')[0], 10);
        const endYear = parseInt(toYM.split('-')[0], 10);

        for (let y = startYear; y <= endYear; y++) {
            const yData = db.yearlyTops[String(y)];
            if (!yData || !yData.months) continue;

            for (let m = 1; m <= 12; m++) {
                const ymKey = `${y}-${pad2(m)}`;
                if (ymKey < fromYM || ymKey > toYM) continue;

                const mData = yData.months[String(m)];
                if (!mData) continue;

                const mPlays = Number(mData.plays || 0);
                totalPlays += mPlays;
                totalKnownHours += mData.hours ? parseFloat(mData.hours) : (mPlays * 3.4 / 60);

                (mData.tracks || []).forEach(t => {
                    const k = `${normalizeTextKey(t.name)}:::${normalizeTextKey(t.artist || '')}`;
                    const cur = trackMap.get(k) || { name: t.name, artist: t.artist, album: t.album, plays: 0, uri: t.uri };
                    cur.plays += t.plays;
                    trackMap.set(k, cur);
                });

                (mData.artists || []).forEach(a => {
                    const k = normalizeTextKey(a.name);
                    const cur = artistMap.get(k) || { name: a.name, plays: 0 };
                    cur.plays += a.plays;
                    artistMap.set(k, cur);
                });

                (mData.albums || []).forEach(al => {
                    const k = `${normalizeTextKey(al.name)}:::${normalizeTextKey(al.artist || '')}`;
                    const cur = albumMap.get(k) || { name: al.name, artist: al.artist, plays: 0 };
                    cur.plays += al.plays;
                    albumMap.set(k, cur);
                });
            }
        }

        return {
            plays: totalPlays,
            hours: totalKnownHours.toFixed(1),
            tracks: Array.from(trackMap.values()).sort((a, b) => b.plays - a.plays),
            artists: Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays),
            albums: Array.from(albumMap.values()).sort((a, b) => b.plays - a.plays)
        };
    }

    function aggregateLiveTracks(tracks) {
        const trackMap = new Map();
        const artistMap = new Map();
        const albumMap = new Map();
        let totalMs = 0;

        for (const t of tracks || []) {
            const name = extractTrackName(t);
            const artist = extractArtistName(t);
            const album = extractAlbumName(t);
            const img = extractImageUrl(t);
            const durMs = Number(t.duration_ms || 0);
            totalMs += durMs > 0 ? durMs : DEFAULT_FALLBACK_MS;

            if (name) {
                const tk = `${normalizeTextKey(name)}:::${normalizeTextKey(artist)}`;
                const prevT = trackMap.get(tk);
                if (prevT) {
                    prevT.plays += 1;
                    if (!prevT.image_url && img) prevT.image_url = img;
                    if (!prevT.album && album) prevT.album = album;
                } else {
                    trackMap.set(tk, { name, artist, album, plays: 1, image_url: img });
                }
            }
            if (artist) {
                const ak = normalizeTextKey(artist);
                const prevA = artistMap.get(ak);
                if (prevA) {
                    prevA.plays += 1;
                    if (!prevA.image_url && img) prevA.image_url = img;
                } else {
                    artistMap.set(ak, { name: artist, plays: 1, image_url: img });
                }
            }
            if (album) {
                const alk = `${normalizeTextKey(album)}:::${normalizeTextKey(artist)}`;
                const prevAl = albumMap.get(alk);
                if (prevAl) {
                    prevAl.plays += 1;
                    if (!prevAl.image_url && img) prevAl.image_url = img;
                } else {
                    albumMap.set(alk, { name: album, artist, plays: 1, image_url: img });
                }
            }
        }

        return {
            plays: (tracks || []).length,
            hours: totalMs / 3600000,
            tracks: Array.from(trackMap.values()).sort((a, b) => b.plays - a.plays),
            artists: Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays),
            albums: Array.from(albumMap.values()).sort((a, b) => b.plays - a.plays),
            uniqueArtists: artistMap.size,
            uniqueAlbums: albumMap.size
        };
    }

    function filterTracksByBounds(tracks, bounds) {
        if (!Array.isArray(tracks) || tracks.length === 0) return [];
        if (!bounds || bounds.kind === 'overall') return tracks;
        return tracks.filter(t => {
            const ms = extractTimestampMs(t);
            if (!ms) return false;
            return ms >= bounds.fromMs && ms <= bounds.toMs;
        });
    }

    function computeRangeStats({
        db = null,
        liveTracks = [],
        source = 'unified',
        range = 'overall',
        tidalEstimates = null,
        overrideDeltaFn = null,
        isOwner = false,
        now = new Date()
    } = {}) {
        const src = normalizeSource(source);
        const r = normalizeRangeKey(range);
        const bounds = getRangeDateBounds(r, now);
        const cutoffIso = getDbCutoffIso(db);
        const cutoffDateStr = cutoffIso.slice(0, 10);

        const dedupedAllLive = dedupeListenEvents(liveTracks || [], 60);
        const scopedLiveSource = src === 'live'
            ? dedupedAllLive
            : filterLiveTracksAfterCutoff(dedupedAllLive, cutoffIso);
        const liveInRange = filterTracksByBounds(scopedLiveSource, bounds);
        const liveAgg = aggregateLiveTracks(liveInRange);

        // Mode 1: Pure Live (Spotify / Supabase only)
        if (src === 'live') {
            const periodDays = computePeriodDays({ range: r, bounds, src: 'live', db, liveInRange, now });
            const avgPerDay = liveAgg.plays > 0 ? liveAgg.plays / periodDays : 0;
            return {
                source: 'live',
                range: r,
                bounds,
                plays: liveAgg.plays,
                hours: liveAgg.hours,
                periodDays,
                avgPerDay,
                uniqueArtists: liveAgg.uniqueArtists,
                uniqueAlbums: liveAgg.uniqueAlbums,
                tracks: liveAgg.tracks,
                artists: liveAgg.artists,
                albums: liveAgg.albums,
                liveInRange,
                staticData: null
            };
        }

        // Mode 2: Unified (Static Archive + Live post-cutoff + Tidal adjustments)
        let staticData = null;
        if (r === 'overall') {
            staticData = db?.yearlyTops?.overall || null;
        } else if (r === 'this-week' || r === '4weeks') {
            // Short windows after cutoff should be purely timestamp-accurate (never pollute with full monthly buckets)
            staticData = bounds.fromD <= cutoffDateStr
                ? getStaticRangeData(db, bounds.fromD, bounds.toD > cutoffDateStr ? cutoffDateStr : bounds.toD)
                : { plays: 0, hours: '0', tracks: [], artists: [], albums: [] };
        } else if (r === 'last-month') {
            staticData = db?.yearlyTops?.[bounds.prevY]?.months?.[bounds.prevM]
                || getStaticRangeData(db, bounds.fromD, bounds.toD);
        } else if (r === 'current-month') {
            staticData = db?.yearlyTops?.[bounds.year]?.months?.[bounds.month]
                || getStaticRangeData(db, bounds.fromD, bounds.toD);
        } else if (r === 'last-6-months' || r === 'era-spotify' || r === 'era-live') {
            staticData = getStaticRangeData(db, bounds.fromD, bounds.toD);
        } else if (r === 'era-tidal') {
            const tTracks = tidalEstimates ? Object.values(tidalEstimates.tracks || {}).map(t => ({
                name: t.name,
                artist: t.artist,
                album: t.album,
                plays: t.plays,
                uri: null
            })).sort((a, b) => b.plays - a.plays) : [];
            const tArtists = tidalEstimates ? Object.entries(tidalEstimates.artists || {}).map(([name, obj]) => ({
                name,
                plays: obj.plays
            })).sort((a, b) => b.plays - a.plays) : [];
            staticData = {
                plays: 16200,
                hours: '850',
                tracks: tTracks,
                artists: tArtists,
                albums: []
            };
        } else if (r.startsWith('dates_')) {
            staticData = bounds.fromD <= cutoffDateStr
                ? getStaticRangeData(db, bounds.fromD, bounds.toD > cutoffDateStr ? cutoffDateStr : bounds.toD)
                : { plays: 0, hours: '0', tracks: [], artists: [], albums: [] };
        } else if (r.startsWith('year-')) {
            staticData = db?.yearlyTops?.[bounds.year] || { plays: 0, hours: '0', tracks: [], artists: [], albums: [] };
        } else if (r.startsWith('month-')) {
            staticData = db?.yearlyTops?.[bounds.year]?.months?.[bounds.month]
                || { plays: 0, hours: '0', tracks: [], artists: [], albums: [] };
        } else {
            staticData = db?.yearlyTops?.overall || null;
        }

        // Compute summary KPI metrics
        let totalPlays = 0;
        let totalHours = 0;
        let uniqueArtists = 0;
        let uniqueAlbums = 0;

        const yearForOverride = r.startsWith('year-') ? bounds.year : (r === 'overall' ? null : undefined);
        const overrideDelta = (yearForOverride !== undefined && typeof overrideDeltaFn === 'function')
            ? Number(overrideDeltaFn(yearForOverride) || 0)
            : 0;

        if (r === 'overall' && db?.summary) {
            const s = db.summary;
            totalPlays = (s.validStreams || 0) + liveAgg.plays + overrideDelta;
            totalHours = parseFloat(s.totalHours || 0) + liveAgg.hours;
            uniqueArtists = (s.totalArtists || 1654) + liveAgg.uniqueArtists;
            uniqueAlbums = (s.totalAlbums || 3847) + liveAgg.uniqueAlbums;
        } else if (r === 'era-tidal') {
            totalPlays = 16200;
            totalHours = 850;
            uniqueArtists = 48;
            uniqueAlbums = 85;
        } else {
            const baseP = Number(staticData?.plays || 0);
            const baseH = staticData?.hours !== undefined
                ? parseFloat(staticData.hours || 0)
                : (baseP * 3.5 / 60);

            totalPlays = Math.max(0, baseP + liveAgg.plays + overrideDelta);
            totalHours = Math.max(0, (Number.isFinite(baseH) ? baseH : (baseP * 3.5 / 60)) + liveAgg.hours);

            if (r.startsWith('year-')) {
                let baseArt = staticData?.totalArtists || (staticData?.artists?.length || 0);
                let baseAlb = staticData?.totalAlbums || (staticData?.albums?.length || 0);
                if (bounds.year === '2026') {
                    baseArt = Math.max(baseArt, 294);
                    baseAlb = Math.max(baseAlb, 300);
                }
                const artSet = new Set((staticData?.artists || []).map(a => normalizeTextKey(a.name)).filter(Boolean));
                const albSet = new Set((staticData?.albums || []).map(al => normalizeTextKey(al.name)).filter(Boolean));
                let extraArt = 0;
                let extraAlb = 0;
                liveAgg.artists.forEach(a => { if (!artSet.has(normalizeTextKey(a.name))) extraArt++; });
                liveAgg.albums.forEach(al => { if (!albSet.has(normalizeTextKey(al.name))) extraAlb++; });
                uniqueArtists = baseArt + extraArt;
                uniqueAlbums = baseAlb + extraAlb;
            } else {
                const artSet = new Set((staticData?.artists || []).map(a => normalizeTextKey(a.name)).filter(Boolean));
                const albSet = new Set((staticData?.albums || []).map(al => normalizeTextKey(al.name)).filter(Boolean));
                liveAgg.artists.forEach(a => artSet.add(normalizeTextKey(a.name)));
                liveAgg.albums.forEach(al => albSet.add(normalizeTextKey(al.name)));
                uniqueArtists = artSet.size;
                uniqueAlbums = albSet.size;
            }
        }

        // Merge Track / Artist / Album lists (accumulate on normalized key collisions, e.g. Special/Deluxe editions)
        const trackMap = new Map();
        const trackBestPlays = new Map();
        (staticData?.tracks || []).forEach(t => {
            const k = `${normalizeTextKey(t.name)}:::${normalizeTextKey(t.artist || '')}`;
            const tPlays = t.plays || 0;
            const existing = trackMap.get(k);
            if (existing) {
                existing.plays += tPlays;
                if (tPlays > (trackBestPlays.get(k) || 0)) {
                    existing.name = t.name;
                    existing.artist = t.artist;
                    if (t.album) existing.album = t.album;
                    if (t.uri) existing.uri = t.uri;
                    trackBestPlays.set(k, tPlays);
                } else if (!existing.uri && t.uri) {
                    existing.uri = t.uri;
                }
            } else {
                trackMap.set(k, {
                    name: t.name,
                    artist: t.artist,
                    album: t.album || '',
                    plays: tPlays,
                    uri: t.uri || null
                });
                trackBestPlays.set(k, tPlays);
            }
        });

        const artistMap = new Map();
        const artistBestPlays = new Map();
        (staticData?.artists || []).forEach(a => {
            const k = normalizeTextKey(a.name);
            const aPlays = a.plays || 0;
            const existing = artistMap.get(k);
            if (existing) {
                existing.plays += aPlays;
                if (aPlays > (artistBestPlays.get(k) || 0)) {
                    existing.name = a.name;
                    artistBestPlays.set(k, aPlays);
                }
            } else {
                artistMap.set(k, { name: a.name, plays: aPlays });
                artistBestPlays.set(k, aPlays);
            }
        });

        const albumMap = new Map();
        const albumBestPlays = new Map();
        (staticData?.albums || []).forEach(al => {
            const k = `${normalizeTextKey(al.name)}:::${normalizeTextKey(al.artist || '')}`;
            const alPlays = al.plays || 0;
            const existing = albumMap.get(k);
            if (existing) {
                existing.plays += alPlays;
                if (alPlays > (albumBestPlays.get(k) || 0)) {
                    existing.name = al.name;
                    existing.artist = al.artist || '';
                    albumBestPlays.set(k, alPlays);
                }
            } else {
                albumMap.set(k, { name: al.name, artist: al.artist || '', plays: alPlays });
                albumBestPlays.set(k, alPlays);
            }
        });

        if (r !== 'era-tidal' && r !== 'era-spotify') {
            liveInRange.forEach(dt => {
                const dtName = extractTrackName(dt);
                const dtArtist = extractArtistName(dt);
                const dtAlbum = extractAlbumName(dt);
                const dtImg = extractImageUrl(dt);

                if (dtName) {
                    const tk = `${normalizeTextKey(dtName)}:::${normalizeTextKey(dtArtist)}`;
                    const existingT = trackMap.get(tk);
                    if (existingT) {
                        existingT.plays += 1;
                        if (!existingT.image_url && dtImg) existingT.image_url = dtImg;
                    } else {
                        const baseTrk = db?.tracksLookup?.[tk];
                        const baseP = baseTrk ? 0 : 0; // static bucket already covers pre-cutoff plays in range
                        trackMap.set(tk, {
                            name: dtName,
                            artist: dtArtist,
                            album: dtAlbum,
                            plays: baseP + 1,
                            image_url: dtImg
                        });
                    }
                }
                if (dtArtist) {
                    const ak = normalizeTextKey(dtArtist);
                    const existingA = artistMap.get(ak);
                    if (existingA) {
                        existingA.plays += 1;
                        if (!existingA.image_url && dtImg) existingA.image_url = dtImg;
                    } else {
                        artistMap.set(ak, { name: dtArtist, plays: 1, image_url: dtImg });
                    }
                }
                if (dtAlbum) {
                    const alk = `${normalizeTextKey(dtAlbum)}:::${normalizeTextKey(dtArtist)}`;
                    const existingAl = albumMap.get(alk);
                    if (existingAl) {
                        existingAl.plays += 1;
                        if (!existingAl.image_url && dtImg) existingAl.image_url = dtImg;
                    } else {
                        albumMap.set(alk, { name: dtAlbum, artist: dtArtist, plays: 1, image_url: dtImg });
                    }
                }
            });
        }

        // Apply Tidal / manual overrides onto track & artist rankings for owner on overall / year-2025 / year-2026 / era-live
        if (isOwner && tidalEstimates && (r === 'overall' || r === 'year-2025' || r === 'year-2026' || r === 'era-live')) {
            const yrKey = r.startsWith('year-') ? bounds.year : null;
            Object.values(tidalEstimates.tracks || {}).forEach(ot => {
                const addP = yrKey ? Number(ot?.years?.[yrKey] || 0) : Number(ot?.plays || 0);
                if (!addP || !ot.name) return;
                const k = `${normalizeTextKey(ot.name)}:::${normalizeTextKey(ot.artist || '')}`;
                const cur = trackMap.get(k);
                if (cur) cur.plays += addP;
            });
            Object.entries(tidalEstimates.artists || {}).forEach(([artName, oa]) => {
                const addP = yrKey ? Number(oa?.years?.[yrKey] || 0) : Number(oa?.plays || 0);
                if (!addP || !artName) return;
                const k = normalizeTextKey(artName);
                const cur = artistMap.get(k);
                if (cur) cur.plays += addP;
            });
        }

        const periodDays = computePeriodDays({ range: r, bounds, src: 'unified', db, liveInRange, now });
        const avgPerDay = totalPlays > 0 ? totalPlays / periodDays : 0;

        return {
            source: 'unified',
            range: r,
            bounds,
            plays: totalPlays,
            hours: totalHours,
            periodDays,
            avgPerDay,
            uniqueArtists,
            uniqueAlbums,
            tracks: Array.from(trackMap.values()).sort((a, b) => b.plays - a.plays),
            artists: Array.from(artistMap.values()).sort((a, b) => b.plays - a.plays),
            albums: Array.from(albumMap.values()).sort((a, b) => b.plays - a.plays),
            liveInRange,
            staticData
        };
    }

    function buildChartSeries({
        db = null,
        liveTracks = [],
        source = 'unified',
        range = 'overall',
        overrideDeltaFn = null,
        cachedDailyMap = null,
        now = new Date()
    } = {}) {
        const src = normalizeSource(source);
        const r = normalizeRangeKey(range);
        const curYear = now.getFullYear();
        const curMonth = now.getMonth() + 1;
        const cutoffIso = getDbCutoffIso(db);
        const dedupedLive = dedupeListenEvents(liveTracks || [], 60);
        const scopedLive = src === 'live'
            ? dedupedLive
            : filterLiveTracksAfterCutoff(dedupedLive, cutoffIso);

        let title = 'Actividad Histórica';
        let dataPoints = [];

        if (r === 'overall' || !r) {
            const years = getAvailableYears(db, scopedLive, now).slice().reverse();
            title = src === 'live'
                ? 'En Vivo (Spotify / Supabase)'
                : `Histórico Total (${years[0] || '2019'} - ${years[years.length - 1] || curYear})`;

            dataPoints = years.map(yr => {
                let p = src === 'live' ? 0 : (db?.yearlyTops?.[yr]?.plays || 0);
                let h = src === 'live' ? 0 : (Number(db?.yearlyTops?.[yr]?.hours) || 0);
                const liveInYear = scopedLive.filter(dt => {
                    const ms = extractTimestampMs(dt);
                    return ms > 0 && String(new Date(ms).getFullYear()) === yr;
                });
                p += liveInYear.length;
                let liveMs = 0;
                for (const dt of liveInYear) {
                    const durMs = Number(dt.duration_ms || 0);
                    liveMs += durMs > 0 ? durMs : DEFAULT_FALLBACK_MS;
                }
                h += liveMs / 3600000;
                if (src === 'unified' && (yr === '2025' || yr === '2026') && typeof overrideDeltaFn === 'function') {
                    const deltaP = Number(overrideDeltaFn(yr) || 0);
                    p = Math.max(0, p + deltaP);
                    h = Math.max(0, h + (deltaP * DEFAULT_FALLBACK_MS) / 3600000);
                }
                return {
                    label: yr,
                    fullLabel: yr,
                    plays: p,
                    hours: h,
                    minutes: Math.round(h * 60),
                    isActive: yr === String(curYear),
                    filterKey: `year-${yr}`
                };
            });
        } else if (r.startsWith('year-')) {
            const targetY = r.replace('year-', '');
            title = `Año ${targetY}`;
            const yData = src === 'live' ? {} : (db?.yearlyTops?.[targetY]?.months || {});
            dataPoints = MESES_CORTO.map((mn, idx) => {
                const mNum = idx + 1;
                let p = yData[String(mNum)]?.plays || 0;
                p += scopedLive.filter(dt => {
                    const ms = extractTimestampMs(dt);
                    if (!ms) return false;
                    const d = new Date(ms);
                    return String(d.getFullYear()) === String(targetY) && (d.getMonth() + 1) === mNum;
                }).length;
                return {
                    label: mn,
                    fullLabel: `${mn} ${targetY}`,
                    plays: p,
                    isActive: String(targetY) === String(curYear) && mNum === curMonth,
                    filterKey: `month-${targetY}-${mNum}`
                };
            });

            if (src === 'unified' && (targetY === '2025' || targetY === '2026') && typeof overrideDeltaFn === 'function') {
                const ovrDelta = Number(overrideDeltaFn(targetY) || 0);
                if (ovrDelta !== 0) {
                    const activePts = dataPoints.filter(pt => pt.plays > 0);
                    const sumActive = activePts.reduce((acc, pt) => acc + pt.plays, 0);
                    if (sumActive > 0) {
                        let distributed = 0;
                        activePts.forEach((pt, i) => {
                            if (i === activePts.length - 1) {
                                pt.plays = Math.max(0, pt.plays + (ovrDelta - distributed));
                            } else {
                                const share = Math.round((pt.plays / sumActive) * ovrDelta);
                                pt.plays = Math.max(0, pt.plays + share);
                                distributed += share;
                            }
                        });
                    }
                }
            }
        } else if (r === 'current-month' || r.startsWith('month-') || r === 'last-month') {
            let targetY = curYear;
            let targetM = curMonth;
            if (r === 'last-month') {
                const lm = getLastMonthBounds(now);
                targetY = parseInt(lm.prevY, 10);
                targetM = parseInt(lm.prevM, 10);
                title = `Mes Pasado (${MESES_LARGO[targetM - 1]} ${targetY})`;
            } else {
                if (r.startsWith('month-')) {
                    const parts = r.split('-');
                    targetY = parseInt(parts[1], 10) || curYear;
                    targetM = parseInt(parts[2], 10) || curMonth;
                }
                title = `${MESES_LARGO[targetM - 1]} ${targetY}`;
            }

            const daysInMonth = new Date(targetY, targetM, 0).getDate();
            const dailyCounts = {};
            for (let d = 1; d <= daysInMonth; d++) dailyCounts[d] = 0;

            scopedLive.forEach(dt => {
                const ms = extractTimestampMs(dt);
                if (!ms) return;
                const d = new Date(ms);
                if (d.getFullYear() === targetY && (d.getMonth() + 1) === targetM) {
                    dailyCounts[d.getDate()] = (dailyCounts[d.getDate()] || 0) + 1;
                }
            });

            if (cachedDailyMap) {
                for (let d = 1; d <= daysInMonth; d++) {
                    if (cachedDailyMap[d] !== undefined && dailyCounts[d] === 0) {
                        dailyCounts[d] = cachedDailyMap[d];
                    }
                }
            }

            const baseMonthPlays = src === 'live' ? 0 : (db?.yearlyTops?.[String(targetY)]?.months?.[String(targetM)]?.plays || 0);
            const finalRecorded = Object.values(dailyCounts).reduce((a, b) => a + b, 0);
            const maxDayToShow = (targetY === curYear && targetM === curMonth) ? Math.min(daysInMonth, now.getDate()) : daysInMonth;

            dataPoints = Array.from({ length: maxDayToShow }, (_, i) => {
                const dayNum = i + 1;
                let p = dailyCounts[dayNum] || 0;
                if (!cachedDailyMap && finalRecorded === 0 && baseMonthPlays > 0) {
                    p = Math.round(baseMonthPlays / daysInMonth);
                }
                return {
                    label: `Día ${dayNum}`,
                    fullLabel: `${dayNum} ${MESES_LARGO[targetM - 1]}`,
                    plays: p,
                    isActive: targetY === curYear && targetM === curMonth && dayNum === now.getDate()
                };
            });
        } else if (r === 'this-week') {
            title = 'Esta Semana';
            const dNames = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
            const weekMap = [0, 0, 0, 0, 0, 0, 0];
            const { fromMs, toMs } = getThisWeekBounds(now);
            scopedLive.forEach(dt => {
                const ms = extractTimestampMs(dt);
                if (ms >= fromMs && ms <= toMs) {
                    const dayIdx = (new Date(ms).getDay() + 6) % 7;
                    weekMap[dayIdx] += 1;
                }
            });
            const todayIdx = (now.getDay() + 6) % 7;
            dataPoints = dNames.map((name, idx) => ({
                label: name,
                fullLabel: name,
                plays: weekMap[idx],
                isActive: idx === todayIdx
            }));
        } else if (r === 'last-6-months') {
            title = 'Últimos 6 Meses';
            for (let i = 5; i >= 0; i--) {
                const d = new Date(curYear, (curMonth - 1) - i, 1);
                const y = d.getFullYear();
                const m = d.getMonth() + 1;
                let p = src === 'live' ? 0 : (db?.yearlyTops?.[String(y)]?.months?.[String(m)]?.plays || 0);
                p += scopedLive.filter(dt => {
                    const ms = extractTimestampMs(dt);
                    if (!ms) return false;
                    const dtDate = new Date(ms);
                    return dtDate.getFullYear() === y && (dtDate.getMonth() + 1) === m;
                }).length;
                dataPoints.push({
                    label: `${MESES_CORTO[m - 1]} '${String(y).slice(2)}`,
                    fullLabel: `${MESES_LARGO[m - 1]} ${y}`,
                    plays: p,
                    isActive: y === curYear && m === curMonth,
                    filterKey: `month-${y}-${m}`
                });
            }
        } else if (r === 'era-spotify') {
            title = 'Era Spotify (2019 - 2025)';
            const years = ['2019', '2020', '2021', '2022', '2023', '2024', '2025'];
            dataPoints = years.map(yr => ({
                label: yr,
                fullLabel: yr,
                plays: db?.yearlyTops?.[yr]?.plays || 0,
                isActive: false,
                filterKey: `year-${yr}`
            }));
        } else if (r === 'era-tidal' || r === 'era-live') {
            const years = getAvailableYears(db, scopedLive, now)
                .filter(yr => Number(yr) >= 2025)
                .reverse();
            title = r === 'era-tidal' ? 'Era Tidal (2025 - 2026)' : `Nueva Era Streaming (2025 - ${years[years.length - 1] || curYear})`;
            dataPoints = years.map(yr => {
                let p = src === 'live' ? 0 : (db?.yearlyTops?.[yr]?.plays || 0);
                if (r === 'era-live') {
                    p += scopedLive.filter(dt => {
                        const ms = extractTimestampMs(dt);
                        return ms > 0 && String(new Date(ms).getFullYear()) === yr;
                    }).length;
                }
                return {
                    label: yr,
                    fullLabel: yr,
                    plays: p,
                    isActive: yr === String(curYear),
                    filterKey: `year-${yr}`
                };
            });
        }

        const totalPlays = dataPoints.reduce((sum, pt) => sum + (pt.plays || 0), 0);
        return { title, totalPlays, dataPoints };
    }

    function parseCsvRowsText(text) {
        const clean = String(text || '').replace(/^\uFEFF/, '');
        const rows = [];
        let row = [];
        let field = '';
        let inQuotes = false;

        for (let i = 0; i < clean.length; i++) {
            const ch = clean[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (clean[i + 1] === '"') {
                        field += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    field += ch;
                }
                continue;
            }
            if (ch === '"') inQuotes = true;
            else if (ch === ',') { row.push(field); field = ''; }
            else if (ch === '\r') {
                if (clean[i + 1] === '\n') i++;
                row.push(field);
                if (row.some(c => c.trim() !== '')) rows.push(row);
                row = []; field = '';
            } else if (ch === '\n') {
                row.push(field);
                if (row.some(c => c.trim() !== '')) rows.push(row);
                row = []; field = '';
            } else {
                field += ch;
            }
        }
        row.push(field);
        if (row.some(c => c.trim() !== '')) rows.push(row);
        return rows;
    }

    function parseTimestampValueMs(raw) {
        if (raw === null || raw === undefined || raw === '') return 0;
        if (typeof raw === 'number' && Number.isFinite(raw)) {
            return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
        }
        const str = String(raw).trim();
        if (!str) return 0;
        if (/^\d+$/.test(str)) {
            const n = Number(str);
            return n < 1e12 ? n * 1000 : n;
        }
        const lfmMatch = str.match(/^(?:[A-Za-z]+\s+)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(?:am|pm))?$/i);
        if (lfmMatch) {
            const sec = lfmMatch[6] || '00';
            const parsed = Date.parse(`${lfmMatch[1]} ${lfmMatch[2]} ${lfmMatch[3]} ${pad2(lfmMatch[4])}:${lfmMatch[5]}:${sec} GMT`);
            if (Number.isFinite(parsed)) return parsed;
        }
        const iso = Date.parse(str);
        return Number.isFinite(iso) ? iso : 0;
    }

    function parseImportedHistoryText(rawText, options = {}) {
        const userId = options.userId || 'Vrak_23';
        const minMs = Number.isFinite(options.minMs) ? options.minMs : 30000;
        const trimmed = String(rawText || '').replace(/^\uFEFF/, '').trim();
        if (!trimmed) return [];

        if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
            const parsed = JSON.parse(trimmed);
            let items = [];
            if (Array.isArray(parsed)) items = parsed;
            else if (Array.isArray(parsed.listens)) items = parsed.listens;
            else if (parsed?.recenttracks?.track) {
                items = Array.isArray(parsed.recenttracks.track) ? parsed.recenttracks.track : [parsed.recenttracks.track];
            } else if (Array.isArray(parsed?.tracks)) {
                items = parsed.tracks;
            }

            const out = [];
            for (const item of items) {
                if (!item || typeof item !== 'object') continue;
                if (item['@attr']?.nowplaying === 'true') continue;

                if ('master_metadata_track_name' in item || 'ms_played' in item) {
                    const trackName = (item.master_metadata_track_name || '').trim();
                    const artistName = (item.master_metadata_album_artist_name || '').trim();
                    const albumName = (item.master_metadata_album_album_name || '').trim();
                    const msPlayed = Number(item.ms_played || 0);
                    const playedMs = parseTimestampValueMs(item.ts || item.played_at);
                    if (!trackName || !artistName || playedMs <= 0 || msPlayed < minMs) continue;
                    const spotifyId = (typeof item.spotify_track_uri === 'string' && item.spotify_track_uri.startsWith('spotify:track:'))
                        ? (item.spotify_track_uri.split(':').pop() || null)
                        : null;
                    out.push({
                        user_id: userId,
                        played_at: new Date(playedMs).toISOString(),
                        track_name: trackName,
                        artist_name: artistName,
                        album_name: albumName || null,
                        duration_ms: Math.round(msPlayed),
                        spotify_track_id: spotifyId,
                        image_url: null
                    });
                    continue;
                }

                if (item.track_name && item.artist_name && item.played_at) {
                    const playedMs = parseTimestampValueMs(item.played_at);
                    if (playedMs <= 0) continue;
                    out.push({
                        user_id: item.user_id || userId,
                        played_at: new Date(playedMs).toISOString(),
                        track_name: String(item.track_name).trim(),
                        artist_name: String(item.artist_name).trim(),
                        album_name: item.album_name ? String(item.album_name).trim() : null,
                        duration_ms: Math.max(0, Math.round(Number(item.duration_ms) || 0)),
                        spotify_track_id: item.spotify_track_id || null,
                        image_url: item.image_url || null
                    });
                    continue;
                }

                const trackName = extractTrackName(item);
                const artistName = extractArtistName(item);
                const albumName = extractAlbumName(item);
                const playedMs = extractTimestampMs(item) || parseTimestampValueMs(item.date?.['#text'] || item.date || item.timestamp);
                if (!trackName || !artistName || playedMs <= 0) continue;
                out.push({
                    user_id: userId,
                    played_at: new Date(playedMs).toISOString(),
                    track_name: trackName,
                    artist_name: artistName,
                    album_name: albumName || null,
                    duration_ms: Number(item.duration_ms || 0),
                    spotify_track_id: item.spotify_track_id || null,
                    image_url: extractImageUrl(item)
                });
            }
            return out;
        }

        const rows = parseCsvRowsText(trimmed);
        if (rows.length === 0) return [];
        const firstLower = rows[0].map(c => c.trim().toLowerCase());
        const hasHeader = firstLower.some(c =>
            ['artist', 'artist_name', 'track', 'track_name', 'date', 'uts', 'utc_time', 'played_at', 'timestamp'].includes(c)
        );
        const colIdx = { artist: 0, album: 1, track: 2, date: 3, uts: -1 };
        let startRow = 0;
        if (hasHeader) {
            startRow = 1;
            colIdx.artist = firstLower.findIndex(c => ['artist', 'artist_name', 'master_metadata_album_artist_name'].includes(c));
            colIdx.album = firstLower.findIndex(c => ['album', 'album_name', 'master_metadata_album_album_name'].includes(c));
            colIdx.track = firstLower.findIndex(c => ['track', 'track_name', 'song', 'master_metadata_track_name'].includes(c));
            colIdx.uts = firstLower.findIndex(c => ['uts', 'timestamp_uts', 'unix'].includes(c));
            colIdx.date = firstLower.findIndex(c => ['utc_time', 'date', 'played_at', 'timestamp', 'ts'].includes(c));
        }

        const records = [];
        for (let i = startRow; i < rows.length; i++) {
            const cols = rows[i];
            const artistName = colIdx.artist >= 0 ? (cols[colIdx.artist] || '').trim() : '';
            const albumName = colIdx.album >= 0 ? (cols[colIdx.album] || '').trim() : '';
            const trackName = colIdx.track >= 0 ? (cols[colIdx.track] || '').trim() : '';
            const rawTs = (colIdx.uts >= 0 && cols[colIdx.uts]) ? cols[colIdx.uts] : (colIdx.date >= 0 ? cols[colIdx.date] : '');
            const playedMs = parseTimestampValueMs(rawTs);
            if (!trackName || !artistName || playedMs <= 0) continue;
            records.push({
                user_id: userId,
                played_at: new Date(playedMs).toISOString(),
                track_name: trackName,
                artist_name: artistName,
                album_name: albumName || null,
                duration_ms: 0,
                spotify_track_id: null,
                image_url: null
            });
        }
        return records;
    }

    function resolveMergedLookupItem(db, type, name, artist) {
        if (!db || !name) return null;
        const lookup = type === 'track'
            ? db.tracksLookup
            : (type === 'album' ? db.albumsLookup : (type === 'artist' ? db.artistsLookup : null));
        if (!lookup || typeof lookup !== 'object') return null;

        const normN = normalizeTextKey(name);
        const normA = normalizeTextKey(artist || '');
        const rawN = String(name || '').trim().toLowerCase();
        const rawA = String(artist || '').trim().toLowerCase();

        const seenRefs = new Set();
        const matches = [];

        for (const entry of Object.values(lookup)) {
            if (!entry || typeof entry !== 'object' || seenRefs.has(entry)) continue;
            seenRefs.add(entry);
            const eN = normalizeTextKey(entry.name || '');
            if (type === 'artist') {
                if (eN && (eN === normN || (normA && eN === normA))) {
                    matches.push(entry);
                }
            } else {
                const eA = normalizeTextKey(entry.artist || '');
                if (eN && eN === normN && (!normA || !eA || eA === normA)) {
                    matches.push(entry);
                }
            }
        }

        if (matches.length === 0) {
            if (type === 'artist') {
                const direct = lookup[rawN] || lookup[rawA];
                if (direct) matches.push(direct);
                else {
                    const foundKey = Object.keys(lookup).find(k => (rawN && k.includes(rawN)) || (rawA && k.includes(rawA)));
                    if (foundKey && lookup[foundKey]) matches.push(lookup[foundKey]);
                }
            } else {
                const directKey = `${rawN}:::${rawA}`;
                if (lookup[directKey]) matches.push(lookup[directKey]);
                else {
                    const foundKey = Object.keys(lookup).find(k => k.startsWith(rawN + ':::') || k.includes(rawN));
                    if (foundKey && lookup[foundKey]) matches.push(lookup[foundKey]);
                }
            }
        }

        if (matches.length === 0) return null;
        if (matches.length === 1) return matches[0];

        matches.sort((a, b) => (b.plays || 0) - (a.plays || 0));
        const primary = matches[0];
        const merged = {
            ...primary,
            plays: 0,
            ms: 0,
            skips: 0,
            first: null,
            last: null,
            years: {},
            months: {}
        };
        if (primary.platforms) merged.platforms = {};

        const trackMap = type === 'album' ? new Map() : null;

        for (const m of matches) {
            merged.plays += Number(m.plays || 0);
            merged.ms += Number(m.ms || 0);
            merged.skips += Number(m.skips || 0);
            if (!merged.uri && m.uri) merged.uri = m.uri;
            if (m.first && (!merged.first || m.first < merged.first)) merged.first = m.first;
            if (m.last && (!merged.last || m.last > merged.last)) merged.last = m.last;

            if (m.years) {
                for (const [y, cnt] of Object.entries(m.years)) {
                    merged.years[y] = (merged.years[y] || 0) + Number(cnt || 0);
                }
            }
            if (m.months) {
                for (const [mk, cnt] of Object.entries(m.months)) {
                    merged.months[mk] = (merged.months[mk] || 0) + Number(cnt || 0);
                }
            }
            if (m.platforms) {
                if (!merged.platforms) merged.platforms = {};
                for (const [p, cnt] of Object.entries(m.platforms)) {
                    merged.platforms[p] = (merged.platforms[p] || 0) + Number(cnt || 0);
                }
            }
            if (trackMap && Array.isArray(m.tracks)) {
                for (const t of m.tracks) {
                    const tk = normalizeTextKey(t.name || '');
                    if (!tk) continue;
                    const prev = trackMap.get(tk);
                    if (prev) {
                        prev.plays += Number(t.plays || 0);
                        if (!prev.uri && t.uri) prev.uri = t.uri;
                        if (typeof t.gap === 'number') prev.gap = Math.max(prev.gap || 0, t.gap);
                    } else {
                        trackMap.set(tk, { ...t, plays: Number(t.plays || 0) });
                    }
                }
            }
        }

        if (trackMap) {
            merged.tracks = Array.from(trackMap.values()).sort((a, b) => (b.plays || 0) - (a.plays || 0));
        }

        return merged;
    }

    return {
        MESES_LARGO,
        MESES_CORTO,
        normalizeTextKey,
        normalizeAlnumKey,
        extractTrackName,
        extractArtistName,
        extractAlbumName,
        extractImageUrl,
        extractTimestampMs,
        computeDedupWindowSec,
        dedupeListenEvents,
        getDbCutoffIso,
        filterLiveTracksAfterCutoff,
        normalizeSource,
        normalizeRangeKey,
        getAvailableYears,
        getThisWeekBounds,
        getLastMonthBounds,
        getLast6MonthsBounds,
        getRangeDateBounds,
        diffDaysInclusive,
        computePeriodDays,
        getStaticRangeData,
        aggregateLiveTracks,
        computeRangeStats,
        buildChartSeries,
        resolveMergedLookupItem,
        parseCsvRowsText,
        parseTimestampValueMs,
        parseImportedHistoryText
    };
}));
