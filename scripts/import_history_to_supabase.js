#!/usr/bin/env node
'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const axios = require('axios');

const DEFAULT_SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || 'https://znbihwazambtwjwizmsn.supabase.co';
const DEFAULT_USER_ID = process.env.LASTFM_OWNER_USER || 'Vrak_23';
const DEFAULT_FROM_ISO = '2026-10-16T00:39:29Z';
const DEFAULT_TO_ISO = '2026-12-01T11:21:34Z';

function normalizeKey(str) {
    return String(str || '')
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
        .replace(/[^\w\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function parseCsvRows(text) {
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
        if (ch === '"') {
            inQuotes = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\r') {
            if (clean[i + 1] === '\n') i++;
            row.push(field);
            if (row.some(c => c.trim() !== '')) rows.push(row);
            row = [];
            field = '';
        } else if (ch === '\n') {
            row.push(field);
            if (row.some(c => c.trim() !== '')) rows.push(row);
            row = [];
            field = '';
        } else {
            field += ch;
        }
    }
    row.push(field);
    if (row.some(c => c.trim() !== '')) rows.push(row);
    return rows;
}

function parseTimestampMs(raw) {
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
    // Last.fm CSV/web dates like "30 Nov 2026, 23:14" or "30 Nov 2026 23:14" (UTC)
    const lfmMatch = str.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (lfmMatch) {
        const sec = lfmMatch[6] || '00';
        const parsed = Date.parse(`${lfmMatch[1]} ${lfmMatch[2]} ${lfmMatch[3]} ${lfmMatch[4].padStart(2, '0')}:${lfmMatch[5]}:${sec} GMT`);
        if (Number.isFinite(parsed)) return parsed;
    }
    const iso = Date.parse(str);
    return Number.isFinite(iso) ? iso : 0;
}

function parseLastFmCsv(csvText, userId = DEFAULT_USER_ID) {
    const rows = parseCsvRows(csvText);
    if (rows.length === 0) return [];

    const firstLower = rows[0].map(c => c.trim().toLowerCase());
    const hasHeader = firstLower.some(c =>
        ['artist', 'artist_name', 'track', 'track_name', 'date', 'uts', 'utc_time', 'played_at', 'timestamp'].includes(c)
    );

    const colIdx = {
        artist: 0,
        album: 1,
        track: 2,
        date: 3,
        uts: -1
    };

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
        const playedMs = parseTimestampMs(rawTs);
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

function parseJsonHistory(data, options = {}) {
    const userId = options.userId || DEFAULT_USER_ID;
    const minMs = Number.isFinite(options.minMs) ? options.minMs : 30000;

    let items = [];
    if (Array.isArray(data)) {
        items = data;
    } else if (data?.recenttracks?.track) {
        items = Array.isArray(data.recenttracks.track) ? data.recenttracks.track : [data.recenttracks.track];
    } else if (Array.isArray(data?.tracks)) {
        items = data.tracks;
    }

    const records = [];
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        if (item['@attr']?.nowplaying === 'true') continue;

        // 1. Spotify Extended Streaming History format
        if ('master_metadata_track_name' in item || 'ms_played' in item) {
            const trackName = (item.master_metadata_track_name || '').trim();
            const artistName = (item.master_metadata_album_artist_name || '').trim();
            const albumName = (item.master_metadata_album_album_name || '').trim();
            const msPlayed = Number(item.ms_played || 0);
            const playedMs = parseTimestampMs(item.ts || item.played_at);
            if (!trackName || !artistName || playedMs <= 0 || msPlayed < minMs) continue;

            let spotifyId = null;
            if (typeof item.spotify_track_uri === 'string' && item.spotify_track_uri.startsWith('spotify:track:')) {
                spotifyId = item.spotify_track_uri.split(':').pop() || null;
            }
            records.push({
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

        // 2. Canonical spotitracker_listens format
        if (item.track_name && item.artist_name && item.played_at) {
            const playedMs = parseTimestampMs(item.played_at);
            if (playedMs <= 0) continue;
            records.push({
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

        // 3. Last.fm recenttracks format
        const trackName = (item.name || '').trim();
        const artistName = (item.artist?.['#text'] || item.artist?.name || (typeof item.artist === 'string' ? item.artist : '')).trim();
        const albumName = (item.album?.['#text'] || item.album?.name || (typeof item.album === 'string' ? item.album : '')).trim();
        const playedMs = parseTimestampMs(item.date?.uts || item.uts || item.date?.['#text'] || item.played_at);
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

function filterAndDedupeRecords(records, options = {}) {
    const fromMs = options.from ? parseTimestampMs(options.from) : 0;
    const toMs = options.to ? parseTimestampMs(options.to) : Infinity;
    const dedupeWindowSec = Number.isFinite(options.dedupeWindowSec) ? options.dedupeWindowSec : 60;

    const sorted = (records || [])
        .map(r => ({ ...r, _ms: parseTimestampMs(r.played_at) }))
        .filter(r => r._ms > 0 && r.track_name && r.artist_name)
        .filter(r => r._ms >= fromMs && r._ms < toMs)
        .sort((a, b) => a._ms - b._ms);

    const lastSeenByTrack = new Map();
    const usedPlayedAt = new Set();
    const out = [];

    for (const item of sorted) {
        const key = `${normalizeKey(item.track_name)}:::${normalizeKey(item.artist_name)}`;
        const prevMs = lastSeenByTrack.get(key);
        if (prevMs !== undefined && Math.abs(item._ms - prevMs) <= dedupeWindowSec * 1000) {
            continue;
        }
        lastSeenByTrack.set(key, item._ms);

        // Avoid intra-batch duplicate unique (user_id, played_at) keys if two distinct tracks share the same second
        let uniqueMs = item._ms;
        while (usedPlayedAt.has(`${item.user_id}:::${uniqueMs}`)) {
            uniqueMs += 1;
        }
        usedPlayedAt.add(`${item.user_id}:::${uniqueMs}`);

        const { _ms, ...clean } = item;
        clean.played_at = new Date(uniqueMs).toISOString();
        out.push(clean);
    }

    return out;
}

function parseInputFile(filePath, options = {}) {
    const raw = fs.readFileSync(filePath, 'utf8');
    const trimmed = raw.replace(/^\uFEFF/, '').trimStart();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        return parseJsonHistory(JSON.parse(trimmed), options);
    }
    return parseLastFmCsv(raw, options.userId || DEFAULT_USER_ID);
}

async function uploadToSupabase(records, options = {}) {
    const supabaseUrl = options.supabaseUrl || DEFAULT_SUPABASE_URL;
    const serviceKey = options.serviceKey || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
    if (!serviceKey) {
        throw new Error('SUPABASE_SERVICE_ROLE_KEY is required unless --dry-run is set');
    }
    const batchSize = options.batchSize || 500;
    let uploaded = 0;

    for (let i = 0; i < records.length; i += batchSize) {
        const chunk = records.slice(i, i + batchSize);
        const resp = await axios.post(
            `${supabaseUrl}/rest/v1/spotitracker_listens?on_conflict=user_id,played_at`,
            chunk,
            {
                headers: {
                    apikey: serviceKey,
                    Authorization: `Bearer ${serviceKey}`,
                    'Content-Type': 'application/json',
                    Prefer: 'resolution=ignore-duplicates,return=minimal'
                },
                timeout: 20000
            }
        );
        if (resp.status < 200 || resp.status >= 300) {
            throw new Error(`Supabase returned HTTP ${resp.status}`);
        }
        uploaded += chunk.length;
    }

    return uploaded;
}

function parseCliArgs(argv) {
    const args = { files: [], from: DEFAULT_FROM_ISO, to: DEFAULT_TO_ISO, userId: DEFAULT_USER_ID, minMs: 30000, dryRun: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '--from') args.from = argv[++i];
        else if (a === '--to') args.to = argv[++i];
        else if (a === '--all-dates') { args.from = '1970-01-01T00:00:00Z'; args.to = '2099-01-01T00:00:00Z'; }
        else if (a === '--user') args.userId = argv[++i];
        else if (a === '--min-ms') args.minMs = parseInt(argv[++i], 10) || 30000;
        else if (a === '--dry-run') args.dryRun = true;
        else if (!a.startsWith('-')) args.files.push(a);
    }
    return args;
}

async function main() {
    const args = parseCliArgs(process.argv.slice(2));
    if (args.files.length === 0) {
        console.error('Uso: node scripts/import_history_to_supabase.js [--dry-run] [--from ISO] [--to ISO] [--all-dates] <archivo1.csv|json> [...]');
        process.exit(1);
    }

    let rawRecords = [];
    for (const file of args.files) {
        const abs = path.resolve(file);
        const parsed = parseInputFile(abs, { userId: args.userId, minMs: args.minMs });
        console.log(`Parsed ${parsed.length} rows from ${path.basename(abs)}`);
        rawRecords.push(...parsed);
    }

    const filtered = filterAndDedupeRecords(rawRecords, { from: args.from, to: args.to });
    console.log(`Filtered & deduplicated to ${filtered.length} listens in [${args.from} .. ${args.to})`);
    if (filtered.length > 0) {
        console.log(`Range: ${filtered[0].played_at} -> ${filtered[filtered.length - 1].played_at}`);
    }

    if (args.dryRun) {
        console.log('Dry-run active: skipping Supabase upload.');
        return;
    }

    const uploaded = await uploadToSupabase(filtered);
    console.log(`Uploaded ${uploaded} listens to Supabase spotitracker_listens.`);
}

if (require.main === module) {
    main().catch(err => {
        console.error('Import error:', err.response?.data || err.message || err);
        process.exit(1);
    });
}

module.exports = {
    parseCsvRows,
    parseTimestampMs,
    parseLastFmCsv,
    parseJsonHistory,
    filterAndDedupeRecords,
    parseInputFile,
    uploadToSupabase
};
