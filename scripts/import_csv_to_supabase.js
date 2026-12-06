require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');

const SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || 'https://znbihwazambtwjwizmsn.supabase.co';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const OWNER_USER_ID = process.env.LASTFM_OWNER_USER || 'Vrak_23';

const CSV_PATH = process.argv[2] || path.join(process.env.USERPROFILE || '', 'Downloads', 'scrobbles-Vrak_23-1796314997.csv');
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

async function main() {
    if (!SUPABASE_SERVICE_KEY) {
        console.error('Falta SUPABASE_SERVICE_ROLE_KEY en .env o en las variables de entorno.');
        process.exit(1);
    }
    if (!fs.existsSync(CSV_PATH)) {
        console.error('No se encontró el CSV en:', CSV_PATH);
        process.exit(1);
    }

    const afterMs = new Date(CUTOFF_AFTER_ISO).getTime();
    const beforeMs = new Date(CUTOFF_BEFORE_ISO).getTime();

    const rawCsv = fs.readFileSync(CSV_PATH, 'utf8');
    const lines = rawCsv.trim().split(/\r?\n/);
    const header = parseCsvLine(lines[0]);
    const idxUts = header.indexOf('uts');
    const idxArtist = header.indexOf('artist');
    const idxAlbum = header.indexOf('album');
    const idxTrack = header.indexOf('track');

    const rowsByTs = new Map();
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

        const playedAt = new Date(msTime).toISOString();
        rowsByTs.set(playedAt, {
            user_id: OWNER_USER_ID,
            played_at: playedAt,
            track_name: track,
            artist_name: artist,
            album_name: album || null,
            duration_ms: 210000,
            spotify_track_id: null,
            image_url: null
        });
    }

    const rows = Array.from(rowsByTs.values());
    console.log(`Insertando ${rows.length} scrobbles en Supabase (spotitracker_listens)...`);

    const batchSize = 500;
    for (let i = 0; i < rows.length; i += batchSize) {
        const batch = rows.slice(i, i + batchSize);
        const res = await fetch(`${SUPABASE_URL}/rest/v1/spotitracker_listens?on_conflict=user_id,played_at`, {
            method: 'POST',
            headers: {
                apikey: SUPABASE_SERVICE_KEY,
                Authorization: `Bearer ${SUPABASE_SERVICE_KEY}`,
                'Content-Type': 'application/json',
                Prefer: 'resolution=ignore-duplicates,return=minimal'
            },
            body: JSON.stringify(batch)
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Supabase error (${res.status}): ${errText}`);
        }
        console.log(`Lote ${Math.floor(i / batchSize) + 1}: ${batch.length} filas procesadas`);
    }

    console.log('Importación a Supabase completada.');
}

main().catch(err => {
    console.error(err.message);
    process.exit(1);
});
