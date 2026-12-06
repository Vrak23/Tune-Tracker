require('dotenv').config({ quiet: true });
const zlib = require('zlib');

const SUPABASE_URL = process.env.SUPABASE_PROJECT_URL || 'https://znbihwazambtwjwizmsn.supabase.co';
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
    || process.env.SUPABASE_ANON_KEY
    || 'sb_publishable_C7JjbD4TMFzBGysYO835GQ_s1rRzvm-';

const GDRIVE_CLIENT_ID = process.env.GDRIVE_CLIENT_ID || '';
const GDRIVE_CLIENT_SECRET = process.env.GDRIVE_CLIENT_SECRET || '';
const GDRIVE_REFRESH_TOKEN = process.env.GDRIVE_REFRESH_TOKEN || '';
const GDRIVE_FOLDER_ID = process.env.GDRIVE_FOLDER_ID || '';
const GDRIVE_FOLDER_NAME = process.env.GDRIVE_FOLDER_NAME || 'Tune-Tracker Backups';
const DRY_RUN = process.argv.includes('--dry-run');

async function fetchAllTableRows(table, orderBy = null) {
    const allRows = [];
    const pageSize = 1000;
    for (let offset = 0; ; offset += pageSize) {
        const orderParam = orderBy ? `&order=${encodeURIComponent(orderBy)}` : '';
        const url = `${SUPABASE_URL}/rest/v1/${table}?select=*${orderParam}&limit=${pageSize}&offset=${offset}`;
        const res = await fetch(url, {
            headers: {
                apikey: SUPABASE_KEY,
                Authorization: `Bearer ${SUPABASE_KEY}`
            }
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Supabase error en ${table} (${res.status}): ${errText}`);
        }
        const rows = await res.json();
        if (!Array.isArray(rows) || rows.length === 0) break;
        allRows.push(...rows);
        if (rows.length < pageSize) break;
    }
    return allRows;
}

async function getGoogleAccessToken() {
    if (!GDRIVE_CLIENT_ID || !GDRIVE_CLIENT_SECRET || !GDRIVE_REFRESH_TOKEN) {
        throw new Error('Faltan credenciales de Google Drive (GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, GDRIVE_REFRESH_TOKEN).');
    }
    const body = new URLSearchParams({
        client_id: GDRIVE_CLIENT_ID,
        client_secret: GDRIVE_CLIENT_SECRET,
        refresh_token: GDRIVE_REFRESH_TOKEN,
        grant_type: 'refresh_token'
    });
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: body.toString()
    });
    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Error renovando token de Google (${res.status}): ${errText}`);
    }
    const data = await res.json();
    if (!data.access_token) throw new Error('Google no devolvió access_token.');
    return data.access_token;
}

async function resolveTargetFolderId(accessToken) {
    if (GDRIVE_FOLDER_ID) return GDRIVE_FOLDER_ID;

    const q = `name='${GDRIVE_FOLDER_NAME.replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(q)}&fields=files(id,name)&pageSize=1`;
    const searchRes = await fetch(searchUrl, {
        headers: { Authorization: `Bearer ${accessToken}` }
    });
    if (!searchRes.ok) {
        const errText = await searchRes.text();
        throw new Error(`Error buscando carpeta en Drive (${searchRes.status}): ${errText}`);
    }
    const searchData = await searchRes.json();
    if (searchData.files?.[0]?.id) {
        return searchData.files[0].id;
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            name: GDRIVE_FOLDER_NAME,
            mimeType: 'application/vnd.google-apps.folder'
        })
    });
    if (!createRes.ok) {
        const errText = await createRes.text();
        throw new Error(`Error creando carpeta en Drive (${createRes.status}): ${errText}`);
    }
    const created = await createRes.json();
    return created.id;
}

async function uploadGzipToDrive(accessToken, folderId, fileName, gzBuffer) {
    const boundary = `tunetracker_boundary_${Date.now()}`;
    const metadata = JSON.stringify({
        name: fileName,
        parents: folderId ? [folderId] : undefined,
        mimeType: 'application/gzip'
    });

    const preamble = Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
        `--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`,
        'utf8'
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
    const multipartBody = Buffer.concat([preamble, gzBuffer, epilogue]);

    const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size', {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': `multipart/related; boundary=${boundary}`,
            'Content-Length': String(multipartBody.length)
        },
        body: multipartBody
    });

    if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Error subiendo backup a Drive (${res.status}): ${errText}`);
    }
    return await res.json();
}

async function main() {
    console.log('Exportando tablas de Supabase...');
    const [listens, curator, profile] = await Promise.all([
        fetchAllTableRows('spotitracker_listens', 'played_at.asc'),
        fetchAllTableRows('spotitracker_curator'),
        fetchAllTableRows('spotitracker_profile')
    ]);

    const snapshot = {
        exported_at: new Date().toISOString(),
        source: 'supabase',
        counts: {
            listens: listens.length,
            curator: curator.length,
            profile: profile.length
        },
        tables: {
            spotitracker_listens: listens,
            spotitracker_curator: curator,
            spotitracker_profile: profile
        }
    };

    const jsonBuffer = Buffer.from(JSON.stringify(snapshot), 'utf8');
    const gzBuffer = zlib.gzipSync(jsonBuffer, { level: 9 });
    const dateTag = new Date().toISOString().slice(0, 10);
    const fileName = `tunetracker-backup-${dateTag}.json.gz`;

    console.log(`Snapshot generado: ${fileName}`);
    console.log(`  Filas -> listens: ${listens.length}, curator: ${curator.length}, profile: ${profile.length}`);
    console.log(`  Tamaño -> JSON: ${(jsonBuffer.length / 1024).toFixed(1)} KB | GZIP: ${(gzBuffer.length / 1024).toFixed(1)} KB`);

    if (DRY_RUN) {
        console.log('Modo --dry-run activo: no se subió a Google Drive.');
        return;
    }

    const accessToken = await getGoogleAccessToken();
    const folderId = await resolveTargetFolderId(accessToken);
    const uploaded = await uploadGzipToDrive(accessToken, folderId, fileName, gzBuffer);
    console.log(`Backup subido a Google Drive correctamente: ${uploaded.name} (id: ${uploaded.id})`);
}

main().catch(err => {
    console.error(err.message);
    process.exit(1);
});
