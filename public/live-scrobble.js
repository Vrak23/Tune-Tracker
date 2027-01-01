(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.TuneTrackerLive = factory();
    }
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    const MIN_STREAM_MS = 30000;
    const MAX_STALE_WALL_ELAPSED_MS = 10 * 60 * 1000;

    function buildTrackIdentity(trackName, artistName) {
        return `${String(trackName || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]/g, '')}:::${String(artistName || '')
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]/g, '')}`;
    }

    function createInitialPlaybackState() {
        return {
            activeTrack: null,
            lastPollAt: 0,
            lastSeenFinishedUts: null
        };
    }

    function findMatchingRecentItem(trackName, artistName, recentItems, startedAtMs, nowMs) {
        if (!Array.isArray(recentItems) || recentItems.length === 0) return null;
        const targetKey = buildTrackIdentity(trackName, artistName);
        if (!targetKey || targetKey === ':::') return null;

        const minMs = Number.isFinite(startedAtMs) ? startedAtMs + 20000 : nowMs - 180000;
        const maxMs = nowMs + 20000;

        let best = null;
        let bestMs = -1;
        for (const item of recentItems) {
            if (!item || !item.played_at) continue;
            const rpMs = new Date(item.played_at).getTime();
            if (!Number.isFinite(rpMs) || rpMs < minMs || rpMs > maxMs) continue;
            if (buildTrackIdentity(item.track_name, item.artist_name) !== targetKey) continue;
            if (rpMs > bestMs) {
                bestMs = rpMs;
                best = { ...item, played_at_ms: rpMs };
            }
        }
        return best;
    }

    function estimatePreviousPlayback(prevTrack, lastPollAt, pollResult, nowMs) {
        if (!prevTrack) {
            return { effectiveProgressMs: 0, advancingMs: 0, estimatedEndedAtMs: nowMs };
        }

        const baseProgress = Math.max(0, Number(prevTrack.progress_ms || 0));
        const maxObserved = Math.max(baseProgress, Number(prevTrack.maxObservedProgressMs || 0));

        let advancingMs = 0;
        if (!prevTrack.isPaused && lastPollAt > 0) {
            const wallElapsed = Math.max(0, nowMs - lastPollAt);
            if (wallElapsed <= MAX_STALE_WALL_ELAPSED_MS) {
                const nextProgress = Math.max(0, Number(pollResult?.progress_ms || 0));
                if (pollResult?.isPlaying && pollResult?.track_name) {
                    if (nextProgress <= wallElapsed) {
                        advancingMs = wallElapsed - nextProgress;
                    } else {
                        advancingMs = Math.min(15000, wallElapsed);
                    }
                } else {
                    advancingMs = wallElapsed;
                }

                const durationMs = Number(prevTrack.duration_ms || 0);
                if (durationMs > 0) {
                    const remainingMs = Math.max(0, durationMs - baseProgress);
                    advancingMs = Math.min(advancingMs, remainingMs);
                }
            }
        }

        const effectiveProgressMs = Math.max(maxObserved, baseProgress + advancingMs);
        const estimatedEndedAtMs = prevTrack.isPaused
            ? (lastPollAt > 0 ? lastPollAt : nowMs)
            : Math.min(nowMs, (lastPollAt > 0 ? lastPollAt : nowMs) + advancingMs);

        return {
            effectiveProgressMs,
            advancingMs,
            estimatedEndedAtMs
        };
    }

    /**
     * Evaluates a `/api/spotify-now-playing` poll response against previous state.
     * Returns `{ nextState, scrobbleToRecord, finishedUtsChanged, shouldSync, shouldDelayedSync, isPaused }`.
     */
    function evaluateLivePlaybackPoll(prevState, pollResult, clientNowMs = Date.now()) {
        const state = prevState || createInitialPlaybackState();
        const prevTrack = state.activeTrack || null;
        const prevPollAt = Number(state.lastPollAt || 0);
        const nowMs = Number.isFinite(Number(pollResult?.server_now_ms))
            ? Number(pollResult.server_now_ms)
            : clientNowMs;

        const isPlaying = Boolean(pollResult?.isPlaying);
        const source = pollResult?.source || (isPlaying ? 'currently-playing' : (pollResult?.track_name ? 'recently-played' : 'none'));
        const isPaused = Boolean(pollResult?.isPaused) || (source === 'currently-playing' && !isPlaying && Boolean(pollResult?.track_name));
        const hasCurrentItem = source === 'currently-playing' && Boolean(pollResult?.track_name);
        const progressMs = Math.max(0, Number(pollResult?.progress_ms || 0));
        const durationMs = Math.max(0, Number(pollResult?.duration_ms || 0));

        const recentItems = Array.isArray(pollResult?.recent_items)
            ? pollResult.recent_items
            : (pollResult?.source === 'recently-played' && pollResult?.track_name && pollResult?.played_at
                ? [{
                    track_name: pollResult.track_name,
                    artist_name: pollResult.artist_name || '',
                    played_at: pollResult.played_at,
                    duration_ms: durationMs
                }]
                : []);

        const nextTrackPayload = hasCurrentItem ? {
            track_name: String(pollResult.track_name),
            artist_name: String(pollResult.artist_name || ''),
            album_name: String(pollResult.album_name || ''),
            duration_ms: durationMs,
            spotify_track_id: pollResult.spotify_track_id || null,
            image_url: pollResult.image_url || null,
            progress_ms: progressMs,
            maxObservedProgressMs: progressMs,
            startedAtMs: Math.max(0, nowMs - progressMs),
            alreadyAccountedAtMs: null,
            isPaused: !isPlaying
        } : null;

        let scrobbleToRecord = null;
        let shouldDelayedSync = false;
        let shouldSync = false;

        if (prevTrack) {
            const prevKey = buildTrackIdentity(prevTrack.track_name, prevTrack.artist_name);
            const currKey = nextTrackPayload
                ? buildTrackIdentity(nextTrackPayload.track_name, nextTrackPayload.artist_name)
                : null;
            const prevStartedAtMs = Number.isFinite(prevTrack.startedAtMs)
                ? prevTrack.startedAtMs
                : Math.max(0, prevPollAt - (prevTrack.progress_ms || 0));

            const recentMatch = findMatchingRecentItem(
                prevTrack.track_name,
                prevTrack.artist_name,
                recentItems,
                prevStartedAtMs,
                nowMs
            );

            if (hasCurrentItem && currKey === prevKey) {
                const maxObserved = Math.max(prevTrack.maxObservedProgressMs || 0, prevTrack.progress_ms || 0);
                const jumpedBackwards = isPlaying && progressMs + 5000 < prevTrack.progress_ms;
                const repeatThreshold = Math.max(25000, Math.floor((prevTrack.duration_ms || 60000) * 0.5));

                if (jumpedBackwards) {
                    const est = estimatePreviousPlayback(prevTrack, prevPollAt, pollResult, nowMs);
                    if (est.effectiveProgressMs >= MIN_STREAM_MS && progressMs < repeatThreshold) {
                        if (recentMatch) {
                            shouldSync = true;
                        } else if (!prevTrack.alreadyAccountedAtMs) {
                            scrobbleToRecord = {
                                track_name: prevTrack.track_name,
                                artist_name: prevTrack.artist_name,
                                album_name: prevTrack.album_name,
                                duration_ms: prevTrack.duration_ms,
                                spotify_track_id: prevTrack.spotify_track_id,
                                image_url: prevTrack.image_url,
                                played_at: new Date(est.estimatedEndedAtMs).toISOString(),
                                track_start_ms: prevStartedAtMs
                            };
                        }
                        // Start fresh tracking window for the repeated play
                        nextTrackPayload.startedAtMs = Math.max(0, nowMs - progressMs);
                        nextTrackPayload.alreadyAccountedAtMs = null;
                    } else {
                        nextTrackPayload.maxObservedProgressMs = Math.max(maxObserved, progressMs);
                        nextTrackPayload.startedAtMs = prevStartedAtMs;
                        nextTrackPayload.alreadyAccountedAtMs = prevTrack.alreadyAccountedAtMs || (recentMatch ? recentMatch.played_at_ms : null);
                    }
                } else {
                    nextTrackPayload.maxObservedProgressMs = Math.max(maxObserved, progressMs);
                    nextTrackPayload.startedAtMs = prevStartedAtMs;
                    nextTrackPayload.alreadyAccountedAtMs = prevTrack.alreadyAccountedAtMs || (recentMatch ? recentMatch.played_at_ms : null);
                    if (!prevTrack.alreadyAccountedAtMs && recentMatch) {
                        shouldSync = true;
                    }
                }
            } else {
                // Track changed, or player stopped / moved to recently-played
                if (prevTrack.alreadyAccountedAtMs) {
                    shouldSync = true;
                } else if (recentMatch) {
                    // Spotify already logged this exact listen in recently-played -> let sync insert canonical row
                    shouldSync = true;
                } else {
                    const est = estimatePreviousPlayback(prevTrack, prevPollAt, pollResult, nowMs);
                    if (est.effectiveProgressMs >= MIN_STREAM_MS) {
                        scrobbleToRecord = {
                            track_name: prevTrack.track_name,
                            artist_name: prevTrack.artist_name,
                            album_name: prevTrack.album_name,
                            duration_ms: prevTrack.duration_ms,
                            spotify_track_id: prevTrack.spotify_track_id,
                            image_url: prevTrack.image_url,
                            played_at: new Date(est.estimatedEndedAtMs).toISOString(),
                            track_start_ms: prevStartedAtMs
                        };
                    } else if (hasCurrentItem || source === 'recently-played') {
                        shouldDelayedSync = true;
                    }
                }
            }
        }

        // Check if Spotify's recently-played timestamp changed
        const finishedRaw = pollResult?.last_played_at || (!hasCurrentItem ? pollResult?.played_at : null);
        const finishedMs = finishedRaw ? new Date(finishedRaw).getTime() : NaN;
        const finishedUts = Number.isFinite(finishedMs) ? String(Math.floor(finishedMs / 1000)) : null;

        let nextSeenFinishedUts = state.lastSeenFinishedUts;
        let finishedUtsChanged = false;
        if (finishedUts) {
            if (nextSeenFinishedUts === null) {
                nextSeenFinishedUts = finishedUts;
                if (prevPollAt > 0 && finishedMs > prevPollAt - 60000) {
                    finishedUtsChanged = true;
                }
            } else if (finishedUts !== nextSeenFinishedUts) {
                nextSeenFinishedUts = finishedUts;
                finishedUtsChanged = true;
            }
        }

        const nextState = {
            activeTrack: nextTrackPayload,
            lastPollAt: nextTrackPayload ? nowMs : 0,
            lastSeenFinishedUts: nextSeenFinishedUts
        };

        return {
            nextState,
            streamToRecord: scrobbleToRecord,
            scrobbleToRecord,
            finishedUtsChanged,
            shouldSync,
            shouldDelayedSync,
            isPaused
        };
    }

    return {
        MIN_STREAM_MS,
        MAX_STALE_WALL_ELAPSED_MS,
        buildTrackIdentity,
        createInitialPlaybackState,
        findMatchingRecentItem,
        estimatePreviousPlayback,
        evaluateLiveStreamPoll: evaluateLivePlaybackPoll,
        evaluateLivePlaybackPoll
    };
}));
