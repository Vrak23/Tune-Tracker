const fs = require('fs');
const path = require('path');

const LISTENS_START_YMD = '2026-10-16';
const UNIFIED_HISTORY_END_YMD = '2026-12-01';
const LOCAL_UNIFIED_HISTORY_PATH = path.join(__dirname, '..', 'public', 'data', 'unified_history.json');
const LOCAL_TIDAL_ESTIMATES_PATH = path.join(__dirname, '..', 'public', 'data', 'tidal_estimates.json');
const RAW_GITHUB_HISTORY_URL =
    'https://raw.githubusercontent.com/Vrak23/Tune-Tracker/main/public/data/unified_history.json';
const RAW_GITHUB_TIDAL_URL =
    'https://raw.githubusercontent.com/Vrak23/Tune-Tracker/main/public/data/tidal_estimates.json';
const HISTORY_CACHE_TTL_MS = 1000 * 60 * 10;
const DATE_YMD_RE = /^\d{4}-\d{2}-\d{2}$/;

let cachedUnifiedHistory = { data: null, fetchedAt: 0, source: null };
let cachedTidalEstimates = { data: null, fetchedAt: 0, source: null };

function normalizeTrackKey(title = '', artist = '') {
    const norm = (s) =>
        String(s || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]/g, '');
    return `${norm(title)}:::${norm(artist)}`;
}

function extractSpotifyIdFromTrack(track) {
    if (track?.spotify_track_id) return String(track.spotify_track_id).trim();
    if (typeof track?.uri === 'string' && track.uri.startsWith('spotify:track:')) {
        return track.uri.replace('spotify:track:', '').trim();
    }
    return '';
}

function primaryArtist(artist = '') {
    if (!artist) return '';
    return String(artist).split(',')[0].replace(/\u00a0/g, ' ').trim();
}

function cleanFeatTitle(title = '') {
    if (!title) return '';
    return String(title)
        .replace(/\s*[\(\[]\s*(feat\.|ft\.|with)[^)\]]*[\)\]]/gi, '')
        .replace(/\s*-\s*((?:19|20)\d{2}\s*(?:mix\s*)?remaster(?:ed)?|remaster(?:ed)?(?:\s*(?:19|20)\d{2})?|remix|radio edit)/gi, '')
        .trim();
}

function dedupeLiveStreamRows(rows = [], windowMs = 60000) {
    if (!Array.isArray(rows) || rows.length <= 1) return Array.isArray(rows) ? rows : [];
    const dated = [];
    const undated = [];
    for (const r of rows) {
        if (!r) continue;
        const ms = r.played_at ? Date.parse(r.played_at) : NaN;
        if (Number.isFinite(ms) && ms > 0) dated.push({ r, ms });
        else undated.push(r);
    }
    dated.sort((a, b) => a.ms - b.ms);
    const lastSeen = new Map();
    const kept = [];
    for (const { r, ms } of dated) {
        const key = normalizeTrackKey(r.track_name, r.artist_name);
        const dur = Number(r.duration_ms || 0);
        const prev = lastSeen.get(key);
        const effectiveWindow = dur > 0 && dur < 60000
            ? Math.min(windowMs, Math.max(25000, dur - 5000))
            : windowMs;
        if (prev !== undefined && (ms - prev) <= effectiveWindow) {
            continue;
        }
        lastSeen.set(key, ms);
        kept.push(r);
    }
    return [...kept, ...undated];
}

function getDefaultRangeForPlaylist(opts = {}) {
    const type = String(opts.releaseType || opts.release_type || '').toLowerCase();
    const title = String(opts.title || '').toLowerCase();
    const rel = String(opts.releaseDate || opts.release_date || '').trim();
    const cycleYear = opts.cycleYear ?? opts.cycle_year ?? null;
    const cycleHalf = opts.cycleHalf ?? opts.cycle_half ?? null;
    const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})/.exec(rel);
    const titleYearMatch = /\b(20\d{2})\b/.exec(title);

    // Compilaciones de fin de año (Steps, The Found Lights, o tipo Compilación)
    if (type === 'compilación' || type === 'compilacion' || /steps|found lights/.test(title)) {
        const year = ymdMatch
            ? ymdMatch[1]
            : (cycleYear ? String(cycleYear) : (titleYearMatch ? titleYearMatch[1] : new Date().getFullYear().toString()));
        let endDate = `${year}-12-20`;
        if (/found lights/.test(title)) {
            endDate = `${year}-12-15`;
        } else if (/steps/.test(title)) {
            endDate = `${year}-12-20`;
        } else if (ymdMatch) {
            endDate = `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}`;
        }
        return {
            range_start: `${year}-01-01`,
            range_end: endDate
        };
    }

    // Semestrales / EP con ciclo
    if (cycleYear && (String(cycleHalf) === '1' || String(cycleHalf) === '2')) {
        const y = parseInt(cycleYear, 10);
        if (!Number.isNaN(y)) {
            if (String(cycleHalf) === '1') {
                return {
                    range_start: `${y - 1}-11-21`,
                    range_end: `${y}-05-20`
                };
            }
            return {
                range_start: `${y}-05-21`,
                range_end: `${y}-11-20`
            };
        }
    }

    // Fallback por fecha de lanzamiento si no hay ciclo
    if (ymdMatch) {
        const year = parseInt(ymdMatch[1], 10);
        const month = parseInt(ymdMatch[2], 10);
        if (month <= 5) {
            return { range_start: `${year - 1}-11-21`, range_end: `${year}-05-20` };
        }
        if (month <= 11) {
            return { range_start: `${year}-05-21`, range_end: `${year}-11-20` };
        }
        return { range_start: `${year}-12-01`, range_end: `${ymdMatch[1]}-${ymdMatch[2]}-${ymdMatch[3]}` };
    }

    return null;
}

function getMonthKeysInRange(startYmd, endYmd) {
    const s = /^(\d{4})-(\d{2})-(\d{2})/.exec(startYmd);
    const e = /^(\d{4})-(\d{2})-(\d{2})/.exec(endYmd);
    if (!s || !e) return [];

    let y = parseInt(s[1], 10);
    let m = parseInt(s[2], 10);
    const endY = parseInt(e[1], 10);
    const endM = parseInt(e[2], 10);

    const out = [];
    let guard = 0;
    while ((y < endY || (y === endY && m <= endM)) && guard < 120) {
        out.push(`${y}-${String(m).padStart(2, '0')}`);
        m++;
        if (m > 12) {
            m = 1;
            y++;
        }
        guard++;
    }
    return out;
}

function lookupTrackEntry(mapByUri, mapByKey, mapByTitleOnly, track) {
    const spId = extractSpotifyIdFromTrack(track);
    const uri = track?.uri || (spId ? `spotify:track:${spId}` : '');
    if (uri && mapByUri.has(uri)) return mapByUri.get(uri);

    const title = track?.title || track?.name || '';
    const artist = track?.artist || '';
    const k1 = normalizeTrackKey(title, artist);
    if (k1 !== ':::' && mapByKey.has(k1)) return mapByKey.get(k1);

    const pArtist = primaryArtist(artist);
    const k2 = normalizeTrackKey(title, pArtist);
    if (k2 !== ':::' && mapByKey.has(k2)) return mapByKey.get(k2);

    const cTitle = cleanFeatTitle(title);
    const k3 = normalizeTrackKey(cTitle, pArtist);
    if (k3 !== ':::' && mapByKey.has(k3)) return mapByKey.get(k3);

    const k4 = normalizeTrackKey(cTitle, artist);
    if (k4 !== ':::' && mapByKey.has(k4)) return mapByKey.get(k4);

    // Coincidencia parcial segura si el título exacto coincide y el artista comparte raíz
    const normTitle = normalizeTrackKey(cTitle, '');
    const normArt = normalizeTrackKey('', pArtist).replace(':::', '');
    if (normTitle !== ':::' && normArt) {
        const candidates = mapByTitleOnly.get(normTitle) || [];
        const found = candidates.find(c => {
            const cArt = normalizeTrackKey('', c.artist).replace(':::', '');
            return cArt && (cArt.includes(normArt) || normArt.includes(cArt));
        });
        if (found) return found;
    }

    return null;
}

function indexLiveStreamCounts(rows = []) {
    const bySpId = new Map();
    const byKey = new Map();

    for (const row of rows) {
        const spId = typeof row?.spotify_track_id === 'string' ? row.spotify_track_id.trim() : '';
        if (spId) {
            bySpId.set(spId, (bySpId.get(spId) || 0) + 1);
        }
        const k1 = normalizeTrackKey(row?.track_name, row?.artist_name);
        if (k1 !== ':::') {
            byKey.set(k1, (byKey.get(k1) || 0) + 1);
        }
        const pArt = primaryArtist(row?.artist_name);
        const k2 = normalizeTrackKey(row?.track_name, pArt);
        if (k2 !== ':::' && k2 !== k1) {
            byKey.set(k2, (byKey.get(k2) || 0) + 1);
        }
        const cTitle = cleanFeatTitle(row?.track_name);
        const k3 = normalizeTrackKey(cTitle, pArt);
        if (k3 !== ':::' && k3 !== k1 && k3 !== k2) {
            byKey.set(k3, (byKey.get(k3) || 0) + 1);
        }
    }
    return { bySpId, byKey };
}

function lookupLiveCount(index, spId, title, artist, pArt, cTitle) {
    if (!index) return 0;
    return (
        (spId ? index.bySpId.get(spId) : undefined) ??
        index.byKey.get(normalizeTrackKey(title, artist)) ??
        index.byKey.get(normalizeTrackKey(title, pArt)) ??
        index.byKey.get(normalizeTrackKey(cTitle, pArt)) ??
        0
    );
}

function makeStreamResult(id, count, source) {
    const n = Math.max(0, Math.round(Number(count) || 0));
    return { id, streams: n, plays: n, source };
}

function computeStreamsForTracks({
    tracks = [],
    rangeStart,
    rangeEnd,
    unifiedHistory = null,
    listensInRange = [],
    streamsInRange = null,
    streamOverridesTracks = {},
    tidalEstimates = null,
    allowYearFallback = true
}) {
    const rawLiveRows = Array.isArray(streamsInRange) ? streamsInRange : (listensInRange || []);
    const dedupedLive = dedupeLiveStreamRows(rawLiveRows, 60000);

    // 1. Indexar streams en vivo dentro del rango exacto [rangeStart, rangeEnd]
    const allLiveIndex = indexLiveStreamCounts(dedupedLive);

    // Particionar live rows para rangos que cruzan Oct-Nov 2026 hacia Dic 2026+
    const cutoffIso = unifiedHistory?.summary?.lastStream || '2026-12-01T11:18:00.000Z';
    const cutoffMs = Date.parse(cutoffIso) || Date.parse('2026-12-01T11:18:00.000Z');
    const octNovRows = [];
    const postCutoffRows = [];
    for (const row of dedupedLive) {
        const ms = row?.played_at ? Date.parse(row.played_at) : NaN;
        if (Number.isFinite(ms) && ms > cutoffMs) {
            postCutoffRows.push(row);
        } else {
            octNovRows.push(row);
        }
    }
    const octNovLiveIndex = indexLiveStreamCounts(octNovRows);
    const postCutoffLiveIndex = indexLiveStreamCounts(postCutoffRows);

    // 2. Indexar unified_history.tracksLookup
    const histByUri = new Map();
    const histByKey = new Map();
    const histByTitleOnly = new Map();

    if (unifiedHistory?.tracksLookup) {
        for (const val of Object.values(unifiedHistory.tracksLookup)) {
            if (!val) continue;
            if (val.uri) histByUri.set(val.uri, val);
            const k = normalizeTrackKey(val.name, val.artist);
            if (k !== ':::') histByKey.set(k, val);
            const kClean = normalizeTrackKey(cleanFeatTitle(val.name), primaryArtist(val.artist));
            if (kClean !== ':::' && !histByKey.has(kClean)) histByKey.set(kClean, val);

            const tNorm = normalizeTrackKey(cleanFeatTitle(val.name), '');
            if (tNorm !== ':::') {
                const list = histByTitleOnly.get(tNorm) || [];
                list.push(val);
                histByTitleOnly.set(tNorm, list);
            }
        }
    }

    // 3. Indexar Tidal estimates + streamOverrides.tracks (overrides tienen prioridad sobre tidal_estimates.json)
    const ovByKey = new Map();
    const indexTidalEntry = (k, v) => {
        if (!v || v.deleted) return;
        ovByKey.set(k, v);
        if (v.name && v.artist) {
            ovByKey.set(normalizeTrackKey(v.name, v.artist), v);
            ovByKey.set(normalizeTrackKey(cleanFeatTitle(v.name), primaryArtist(v.artist)), v);
        }
    };
    if (tidalEstimates?.tracks && typeof tidalEstimates.tracks === 'object') {
        for (const [k, v] of Object.entries(tidalEstimates.tracks)) {
            indexTidalEntry(k, v);
        }
    }
    for (const [k, v] of Object.entries(streamOverridesTracks || {})) {
        if (v?.deleted) {
            ovByKey.delete(k);
            if (v.name && v.artist) {
                ovByKey.delete(normalizeTrackKey(v.name, v.artist));
                ovByKey.delete(normalizeTrackKey(cleanFeatTitle(v.name), primaryArtist(v.artist)));
            }
        } else {
            indexTidalEntry(k, v);
        }
    }

    // Meses del rango para unified_history
    const usePureListens = rangeStart >= LISTENS_START_YMD;
    const usesListensPart = rangeEnd >= LISTENS_START_YMD;
    const historyEnd = rangeEnd > UNIFIED_HISTORY_END_YMD ? UNIFIED_HISTORY_END_YMD : rangeEnd;
    const monthKeys = usePureListens
        ? []
        : getMonthKeysInRange(rangeStart, usesListensPart ? '2026-09-30' : historyEnd);
    const fullRangeMonthKeys = getMonthKeysInRange(rangeStart, rangeEnd);

    // Solo aplicar fallback de Era Tidal / acumulado anual si el rango toca el hueco Tidal (Ago 2025 – Jul 2026)
    const overlapsTidalGap = rangeStart <= '2026-07-31' && rangeEnd >= '2025-08-16';
    const canUseFallback = allowYearFallback && overlapsTidalGap;

    // Año objetivo para fallback (ej. 2025 en Era Tidal)
    const endYearMatch = /^(\d{4})/.exec(rangeEnd);
    const targetYear = endYearMatch ? endYearMatch[1] : '';

    return tracks.map((t, idx) => {
        const id = t?.id || t?.uri || `track-${idx + 1}`;
        if (t?.is_tba) {
            return makeStreamResult(id, 0, 'none');
        }

        const spId = extractSpotifyIdFromTrack(t);
        const title = t?.title || t?.name || '';
        const artist = t?.artist || '';
        const pArt = primaryArtist(artist);
        const cTitle = cleanFeatTitle(title);

        // Conteo exacto en spotitracker_listens (desde 2026-10-16)
        const listensPlays = usesListensPart
            ? lookupLiveCount(allLiveIndex, spId, title, artist, pArt, cTitle)
            : 0;

        // Conteo en meses de unified_history
        let histEntry = !usePureListens
            ? lookupTrackEntry(histByUri, histByKey, histByTitleOnly, t)
            : null;

        const sumMonthsForEntry = (entry, keys = monthKeys) => {
            if (!entry?.months || keys.length === 0) return 0;
            let total = 0;
            for (const mk of keys) {
                if (entry.months[mk]) total += entry.months[mk];
            }
            return total;
        };

        let histMonthPlays = sumMonthsForEntry(histEntry);

        // Si el URI exacto (ej. Remaster) no tiene streams en esos meses, buscar la edición estándar equivalente
        if (!usePureListens && monthKeys.length > 0 && histMonthPlays === 0) {
            const normTitle = normalizeTrackKey(cTitle, '');
            const normArt = normalizeTrackKey('', pArt).replace(':::', '');
            if (normTitle !== ':::' && normArt) {
                const candidates = histByTitleOnly.get(normTitle) || [];
                let bestEntry = histEntry;
                let bestPlays = 0;
                for (const cand of candidates) {
                    const cArt = normalizeTrackKey('', cand.artist).replace(':::', '');
                    if (cArt && (cArt.includes(normArt) || normArt.includes(cArt))) {
                        const p = sumMonthsForEntry(cand);
                        if (p > bestPlays) {
                            bestPlays = p;
                            bestEntry = cand;
                        }
                    }
                }
                if (bestPlays > 0) {
                    histEntry = bestEntry;
                    histMonthPlays = bestPlays;
                }
            }
        }

        // Si el rango cruza el límite 2026-10-16 desde antes de octubre, reconciliar Oct/Nov sin doble conteo ni pérdida
        if (!usePureListens && usesListensPart && rangeStart < LISTENS_START_YMD && rangeEnd >= '2026-10-01') {
            const histOctNov = histEntry?.months
                ? (histEntry.months['2026-10'] || 0) + (rangeEnd >= '2026-11-01' ? (histEntry.months['2026-11'] || 0) : 0)
                : 0;

            if (rangeEnd <= '2026-11-30') {
                const combined = histMonthPlays + Math.max(histOctNov, listensPlays);
                if (combined > 0) {
                    return makeStreamResult(
                        id,
                        combined,
                        histMonthPlays > 0 || histOctNov > listensPlays ? 'history_months' : 'listens'
                    );
                }
            } else {
                // Rango cruza hacia Dic 2026+: pre-Oct (hist) + max(histOctNov, liveOctNov) + postCutoff live
                const liveOctNov = lookupLiveCount(octNovLiveIndex, spId, title, artist, pArt, cTitle);
                const livePostCutoff = lookupLiveCount(postCutoffLiveIndex, spId, title, artist, pArt, cTitle);
                const combined = histMonthPlays + Math.max(histOctNov, liveOctNov) + livePostCutoff;
                if (combined > 0) {
                    const hasHist = histMonthPlays > 0 || histOctNov > 0;
                    const srcLabel = hasHist && livePostCutoff > 0
                        ? 'history+listens'
                        : (hasHist ? 'history_months' : 'listens');
                    return makeStreamResult(id, combined, srcLabel);
                }
            }
        }

        const directSum = histMonthPlays + listensPlays;
        if (directSum > 0) {
            return makeStreamResult(
                id,
                directSum,
                listensPlays > 0 && histMonthPlays === 0 ? 'listens' : 'history_months'
            );
        }

        // Fallback para Era Tidal (Ago 2025 – Jul 2026)
        if (canUseFallback && targetYear) {
            const ovEntry =
                ovByKey.get(normalizeTrackKey(title, artist)) ||
                ovByKey.get(normalizeTrackKey(title, pArt)) ||
                ovByKey.get(normalizeTrackKey(cTitle, pArt)) ||
                null;

            if (ovEntry) {
                const monthlyOv = sumMonthsForEntry(ovEntry, fullRangeMonthKeys);
                const yrOv = ovEntry.years?.[targetYear];
                const ovVal = monthlyOv > 0 ? monthlyOv : (typeof yrOv === 'number' ? yrOv : 0);
                if (ovVal > 0) {
                    return makeStreamResult(id, ovVal, 'tidal_override');
                }
            }

            const histForFallback = histEntry || lookupTrackEntry(histByUri, histByKey, histByTitleOnly, t);
            if (histForFallback?.years?.[targetYear] > 0) {
                return makeStreamResult(id, histForFallback.years[targetYear], 'history_year');
            }
        }

        const existingCount = Number(t?.streams ?? t?.plays ?? 0);
        if (!unifiedHistory && rawLiveRows.length === 0 && Number.isFinite(existingCount) && existingCount > 0) {
            return makeStreamResult(id, existingCount, 'kept');
        }

        return makeStreamResult(id, 0, 'none');
    });
}

function resetUnifiedHistoryCache() {
    cachedUnifiedHistory = { data: null, fetchedAt: 0, source: null };
    cachedTidalEstimates = { data: null, fetchedAt: 0, source: null };
}

async function loadJsonWithFallbacks(cacheObj, localPath, baseUrl, relativeWebPath, rawGithubUrl, label) {
    if (cacheObj.data && Date.now() - cacheObj.fetchedAt < HISTORY_CACHE_TTL_MS) {
        return { data: cacheObj.data, source: cacheObj.source };
    }

    try {
        if (fs.existsSync(localPath)) {
            const raw = fs.readFileSync(localPath, 'utf8');
            const parsed = JSON.parse(raw);
            cacheObj.data = parsed;
            cacheObj.fetchedAt = Date.now();
            cacheObj.source = 'local';
            return { data: parsed, source: 'local' };
        }
    } catch (err) {
        console.warn(`No se pudo leer ${label} local:`, err.message);
    }

    const candidateUrls = [];
    if (baseUrl) {
        candidateUrls.push({
            url: `${baseUrl.replace(/\/+$/, '')}${relativeWebPath}`,
            source: 'origin'
        });
    }
    candidateUrls.push({ url: rawGithubUrl, source: 'github' });

    for (const candidate of candidateUrls) {
        try {
            const res = await fetch(candidate.url, { cache: 'no-store' });
            if (!res.ok) continue;
            const parsed = await res.json();
            if (parsed && typeof parsed === 'object') {
                cacheObj.data = parsed;
                cacheObj.fetchedAt = Date.now();
                cacheObj.source = candidate.source;
                return { data: parsed, source: candidate.source };
            }
        } catch (err) {
            console.warn(`No se pudo descargar ${label} desde ${candidate.source}:`, err.message);
        }
    }

    return { data: cacheObj.data, source: cacheObj.source || 'unavailable' };
}

async function loadUnifiedHistory(baseUrl = '') {
    return loadJsonWithFallbacks(
        cachedUnifiedHistory,
        LOCAL_UNIFIED_HISTORY_PATH,
        baseUrl,
        '/data/unified_history.json',
        RAW_GITHUB_HISTORY_URL,
        'unified_history.json'
    );
}

async function loadTidalEstimates(baseUrl = '') {
    return loadJsonWithFallbacks(
        cachedTidalEstimates,
        LOCAL_TIDAL_ESTIMATES_PATH,
        baseUrl,
        '/data/tidal_estimates.json',
        RAW_GITHUB_TIDAL_URL,
        'tidal_estimates.json'
    );
}

async function fetchStreamsInRange(supabaseFetch, rangeStart, rangeEnd, userId) {
    // Si todo el rango es anterior a 2026-10-16, no hay filas en spotitracker_listens
    if (rangeEnd < LISTENS_START_YMD) return [];

    const startIso = `${rangeStart}T00:00:00-05:00`;
    const endIso = `${rangeEnd}T23:59:59-05:00`;
    const pageSize = 1000;
    const maxOffset = 100000;
    const all = [];

    for (let offset = 0; offset < maxOffset; offset += pageSize) {
        const query = [
            `spotitracker_listens?user_id=eq.${encodeURIComponent(userId)}`,
            `played_at=gte.${encodeURIComponent(startIso)}`,
            `played_at=lte.${encodeURIComponent(endIso)}`,
            'select=played_at,track_name,artist_name,duration_ms,spotify_track_id',
            'order=played_at.asc',
            `limit=${pageSize}`,
            `offset=${offset}`
        ].join('&');

        const page = await supabaseFetch(query);
        if (!Array.isArray(page) || page.length === 0) break;
        all.push(...page);
        if (page.length < pageSize) break;
    }

    return all;
}

function isValidYmd(value) {
    return DATE_YMD_RE.test(String(value || ''));
}

module.exports = {
    LISTENS_START_YMD,
    UNIFIED_HISTORY_END_YMD,
    normalizeTrackKey,
    extractSpotifyIdFromTrack,
    dedupeLiveStreamRows,
    getDefaultRangeForPlaylist,
    getMonthKeysInRange,
    computeStreamsForTracks,
    loadUnifiedHistory,
    loadTidalEstimates,
    resetUnifiedHistoryCache,
    fetchStreamsInRange,
    fetchListensInRange: fetchStreamsInRange,
    isValidYmd
};
