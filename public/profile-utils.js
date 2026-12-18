(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.TuneTrackerProfile = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    const MAX_DISPLAY_NAME_LENGTH = 40;
    const MIN_DISPLAY_NAME_LENGTH = 2;
    const MAX_AVATAR_DATA_URL_LENGTH = 450000;
    const SAFE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

    function normalizeDisplayNameInput(rawName) {
        if (typeof rawName !== 'string') return '';
        return rawName.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
    }

    function validateProfileDisplayName(rawName) {
        const cleaned = normalizeDisplayNameInput(rawName);
        if (!cleaned) {
            return {
                valid: false,
                value: '',
                error: 'Ingresa un nombre para tu perfil.'
            };
        }
        if (cleaned.length < MIN_DISPLAY_NAME_LENGTH) {
            return {
                valid: false,
                value: cleaned,
                error: `El nombre debe tener al menos ${MIN_DISPLAY_NAME_LENGTH} caracteres.`
            };
        }
        if (cleaned.length > MAX_DISPLAY_NAME_LENGTH) {
            return {
                valid: false,
                value: cleaned.slice(0, MAX_DISPLAY_NAME_LENGTH),
                error: `El nombre no puede superar los ${MAX_DISPLAY_NAME_LENGTH} caracteres.`
            };
        }
        return {
            valid: true,
            value: cleaned,
            error: ''
        };
    }

    function sanitizeAvatarDataUrl(rawUrl) {
        if (typeof rawUrl !== 'string') return null;
        const trimmed = rawUrl.trim();
        if (!trimmed) return null;
        if (trimmed.length <= MAX_AVATAR_DATA_URL_LENGTH && SAFE_DATA_URL_RE.test(trimmed)) {
            return trimmed;
        }
        if (trimmed.length <= 2048 && /^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
            return trimmed;
        }
        return null;
    }

    function normalizeCustomProfileRecord(raw) {
        if (!raw || typeof raw !== 'object') {
            return { displayName: null, avatarDataUrl: null, updatedAt: null };
        }
        const nameCheck = typeof raw.displayName === 'string'
            ? validateProfileDisplayName(raw.displayName)
            : { valid: false, value: '' };
        const avatarDataUrl = sanitizeAvatarDataUrl(raw.avatarDataUrl);
        const updatedAt = typeof raw.updatedAt === 'string' && !Number.isNaN(Date.parse(raw.updatedAt))
            ? raw.updatedAt
            : null;
        return {
            displayName: nameCheck.valid ? nameCheck.value : null,
            avatarDataUrl,
            updatedAt
        };
    }

    function mergeProfileRecords(localRaw, remoteRaw) {
        const local = normalizeCustomProfileRecord(localRaw);
        const remote = normalizeCustomProfileRecord(remoteRaw);

        const localMs = local.updatedAt ? Date.parse(local.updatedAt) : 0;
        const remoteMs = remote.updatedAt ? Date.parse(remote.updatedAt) : 0;

        if (remoteMs > localMs) {
            return remote;
        }
        if (localMs > remoteMs) {
            return local;
        }
        return {
            displayName: local.displayName || remote.displayName || null,
            avatarDataUrl: local.avatarDataUrl || remote.avatarDataUrl || null,
            updatedAt: local.updatedAt || remote.updatedAt || null
        };
    }

    function computeProfileIdentity(opts = {}) {
        const {
            customProfile = null,
            isDemo = false,
            isOwner = false,
            lastfmUser = '',
            authUsername = '',
            defaultAvatar = ''
        } = opts;

        const normalized = normalizeCustomProfileRecord(customProfile);
        const cleanLastfm = typeof lastfmUser === 'string' ? lastfmUser.trim() : '';
        const cleanAuth = typeof authUsername === 'string' ? authUsername.trim() : '';
        const rawHandle = cleanAuth || cleanLastfm || (isOwner ? 'vrak' : '');

        let defaultDisplayName = 'Usuario';
        let defaultGreetingName = 'Explorador';

        if (isDemo) {
            defaultDisplayName = 'Modo Demo';
            defaultGreetingName = 'Explorador';
        } else if (isOwner) {
            defaultDisplayName = 'Rodrigo';
            defaultGreetingName = 'Rodrigo';
        } else if (cleanLastfm) {
            defaultDisplayName = cleanLastfm;
            defaultGreetingName = `@${cleanLastfm}`;
        } else if (cleanAuth) {
            defaultDisplayName = cleanAuth;
            defaultGreetingName = `@${cleanAuth}`;
        }

        const hasCustomName = Boolean(normalized.displayName);
        const displayName = hasCustomName ? normalized.displayName : defaultDisplayName;
        const greetingName = hasCustomName ? normalized.displayName : defaultGreetingName;
        const avatarUrl = normalized.avatarDataUrl || defaultAvatar;

        return {
            displayName,
            greetingName,
            handle: isDemo ? 'Cuenta de demostración' : (rawHandle ? `@${rawHandle}` : ''),
            avatarUrl,
            hasCustomAvatar: Boolean(normalized.avatarDataUrl),
            hasCustomName
        };
    }

    return {
        MAX_DISPLAY_NAME_LENGTH,
        MIN_DISPLAY_NAME_LENGTH,
        MAX_AVATAR_DATA_URL_LENGTH,
        normalizeDisplayNameInput,
        validateProfileDisplayName,
        sanitizeAvatarDataUrl,
        normalizeCustomProfileRecord,
        mergeProfileRecords,
        computeProfileIdentity
    };
}));
