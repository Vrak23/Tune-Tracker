const test = require('node:test');
const assert = require('node:assert/strict');

const profileUtils = require('../public/profile-utils');

test('validateProfileDisplayName trims, collapses spaces, and enforces length bounds', () => {
    assert.deepEqual(profileUtils.validateProfileDisplayName('   '), {
        valid: false,
        value: '',
        error: 'Ingresa un nombre para tu perfil.'
    });

    assert.equal(profileUtils.validateProfileDisplayName('A').valid, false);
    assert.equal(profileUtils.validateProfileDisplayName('A'.repeat(41)).valid, false);

    const ok = profileUtils.validateProfileDisplayName('  Rodrigo   Llanos 🎵 ');
    assert.equal(ok.valid, true);
    assert.equal(ok.value, 'Rodrigo Llanos 🎵');
    assert.equal(ok.error, '');
});

test('sanitizeAvatarDataUrl accepts safe image data URLs and rejects SVG/JS/oversized values', () => {
    const validWebp = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
    assert.equal(profileUtils.sanitizeAvatarDataUrl(validWebp), validWebp);
    assert.equal(profileUtils.sanitizeAvatarDataUrl('https://cdn.example.com/avatar.jpg'), 'https://cdn.example.com/avatar.jpg');

    assert.equal(profileUtils.sanitizeAvatarDataUrl('data:image/svg+xml,<svg onload="alert(1)"></svg>'), null);
    assert.equal(profileUtils.sanitizeAvatarDataUrl('javascript:alert(1)'), null);
    assert.equal(profileUtils.sanitizeAvatarDataUrl('http://insecure.example.com/a.png'), null);
    assert.equal(profileUtils.sanitizeAvatarDataUrl('data:image/png;base64,' + 'A'.repeat(460000)), null);
});

test('mergeProfileRecords picks newer updatedAt timestamp including cleared fields', () => {
    const older = {
        displayName: 'Viejo Nombre',
        avatarDataUrl: 'data:image/png;base64,AAAA',
        updatedAt: '2026-12-18T10:00:00.000Z'
    };
    const newerRemovedPhoto = {
        displayName: 'Nuevo Nombre',
        avatarDataUrl: null,
        updatedAt: '2026-12-18T11:00:00.000Z'
    };

    const merged = profileUtils.mergeProfileRecords(older, newerRemovedPhoto);
    assert.equal(merged.displayName, 'Nuevo Nombre');
    assert.equal(merged.avatarDataUrl, null);
    assert.equal(merged.updatedAt, '2026-12-18T11:00:00.000Z');
});

test('computeProfileIdentity resolves custom name/avatar over defaults cleanly', () => {
    const fallback = 'data:image/svg+xml,default';
    const base = profileUtils.computeProfileIdentity({
        customProfile: null,
        isOwner: true,
        authUsername: 'vrak',
        defaultAvatar: fallback
    });
    assert.equal(base.displayName, 'Rodrigo');
    assert.equal(base.greetingName, 'Rodrigo');
    assert.equal(base.handle, '@vrak');
    assert.equal(base.avatarUrl, fallback);
    assert.equal(base.hasCustomAvatar, false);

    const custom = profileUtils.computeProfileIdentity({
        customProfile: {
            displayName: 'Vrak Studio',
            avatarDataUrl: 'data:image/jpeg;base64,/9j/4AAQ',
            updatedAt: '2026-12-18T12:00:00.000Z'
        },
        isOwner: true,
        authUsername: 'vrak',
        defaultAvatar: fallback
    });
    assert.equal(custom.displayName, 'Vrak Studio');
    assert.equal(custom.greetingName, 'Vrak Studio');
    assert.equal(custom.handle, '@vrak');
    assert.equal(custom.avatarUrl, 'data:image/jpeg;base64,/9j/4AAQ');
    assert.equal(custom.hasCustomAvatar, true);
    assert.equal(custom.hasCustomName, true);
});
