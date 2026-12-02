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
        return `${String(trackName || '').trim().toLowerCase()}:::${String(artistName || '').trim().toLowerCase()}`;
    }

    function createInitialPlaybackState() {
        return {
            activeTrack: null,
            lastPollAt: 0,
            lastSeenFinishedUts: null
        };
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
     * Returns `{ nextState, scrobbleToRecord, finishedUtsChanged, shouldDelayedSync }`.
     */
    function evaluateLivePlaybackPoll(prevState, pollResult, nowMs = Date.now()) {
        const state = prevState || createInitialPlaybackState();
        const prevTrack = state.activeTrack || null;
        const prevPollAt = Number(state.lastPollAt || 0);

        const isPlaying = Boolean(pollResult?.isPlaying);
        const source = pollResult?.source || (isPlaying ? 'currently-playing' : (pollResult?.track_name ? 'recently-played' : 'none'));
        const isPaused = Boolean(pollResult?.isPaused) || (source === 'currently-playing' && !isPlaying && Boolean(pollResult?.track_name));
        const hasCurrentItem = source === 'currently-playing' && Boolean(pollResult?.track_name);
        const progressMs = Math.max(0, Number(pollResult?.progress_ms || 0));
        const durationMs = Math.max(0, Number(pollResult?.duration_ms || 0));

        const nextTrackPayload = hasCurrentItem ? {
            track_name: String(pollResult.track_name),
            artist_name: String(pollResult.artist_name || ''),
            album_name: String(pollResult.album_name || ''),
            duration_ms: durationMs,
            spotify_track_id: pollResult.spotify_track_id || null,
            image_url: pollResult.image_url || null,
            progress_ms: progressMs,
            maxObservedProgressMs: progressMs,
            isPaused: !isPlaying
        } : null;

        let scrobbleToRecord = null;
        let shouldDelayedSync = false;

        if (prevTrack) {
            const prevKey = buildTrackIdentity(prevTrack.track_name, prevTrack.artist_name);
            const currKey = nextTrackPayload
                ? buildTrackIdentity(nextTrackPayload.track_name, nextTrackPayload.artist_name)
                : null;

            if (hasCurrentItem && currKey === prevKey) {
                const maxObserved = Math.max(prevTrack.maxObservedProgressMs || 0, prevTrack.progress_ms || 0);
                const jumpedBackwards = isPlaying && progressMs + 5000 < prevTrack.progress_ms;
                const repeatThreshold = Math.max(25000, Math.floor((prevTrack.duration_ms || 60000) * 0.5));

                if (jumpedBackwards) {
                    const est = estimatePreviousPlayback(prevTrack, prevPollAt, pollResult, nowMs);
                    if (est.effectiveProgressMs >= MIN_STREAM_MS && progressMs < repeatThreshold) {
                        scrobbleToRecord = {
                            track_name: prevTrack.track_name,
                            artist_name: prevTrack.artist_name,
                            album_name: prevTrack.album_name,
                            duration_ms: prevTrack.duration_ms,
                            spotify_track_id: prevTrack.spotify_track_id,
                            image_url: prevTrack.image_url,
                            played_at: new Date(est.estimatedEndedAtMs).toISOString()
                        };
                    } else {
                        nextTrackPayload.maxObservedProgressMs = Math.max(maxObserved, progressMs);
                    }
                } else {
                    nextTrackPayload.maxObservedProgressMs = Math.max(maxObserved, progressMs);
                }
            } else {
                // Track changed, or player stopped / moved to recently-played
                const est = estimatePreviousPlayback(prevTrack, prevPollAt, pollResult, nowMs);
                if (est.effectiveProgressMs >= MIN_STREAM_MS) {
                    let playedAtIso = new Date(est.estimatedEndedAtMs).toISOString();
                    if (
                        source === 'recently-played' &&
                        pollResult?.track_name &&
                        pollResult?.played_at &&
                        buildTrackIdentity(pollResult.track_name, pollResult.artist_name) === prevKey
                    ) {
                        const rpMs = new Date(pollResult.played_at).getTime();
                        if (Number.isFinite(rpMs) && Math.abs(rpMs - est.estimatedEndedAtMs) <= 60000) {
                            playedAtIso = new Date(rpMs).toISOString();
                        }
                    }
                    scrobbleToRecord = {
                        track_name: prevTrack.track_name,
                        artist_name: prevTrack.artist_name,
                        album_name: prevTrack.album_name,
                        duration_ms: prevTrack.duration_ms,
                        spotify_track_id: prevTrack.spotify_track_id,
                        image_url: prevTrack.image_url,
                        played_at: playedAtIso
                    };
                } else if (hasCurrentItem || source === 'recently-played') {
                    // Track changed with < 30s observed locally (e.g., scrubbed or stale tab) -> check Spotify recently-played shortly
                    shouldDelayedSync = true;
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
            scrobbleToRecord,
            finishedUtsChanged,
            shouldDelayedSync,
            isPaused
        };
    }

    return {
        MIN_STREAM_MS,
        MAX_STALE_WALL_ELAPSED_MS,
        buildTrackIdentity,
        createInitialPlaybackState,
        estimatePreviousPlayback,
        evaluateLivePlaybackPoll
    };
}));
