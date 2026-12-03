/**
 * Subtitle Service for ZTV Stream
 * Automatically fetches & resolves subtitles (Bahasa Indonesia, English, etc.) for Zetware Cloud.
 */

export interface SubtitleTrack {
    id: string;
    lang: string;
    rawLang?: string;
    label: string;
    fileName?: string;
    url: string;
    source?: string;
    isDefault?: boolean;
}

export interface SubtitleSearchResponse {
    success: boolean;
    imdb_id?: string;
    sources?: string[];
    subtitles: SubtitleTrack[];
}

export interface FetchSubtitlesOptions {
    source?: string;
    refresh?: boolean;
}

/**
 * Fetch available subtitles for a movie or TV show episode
 */
export async function fetchSubtitlesForMedia(
    tmdbId?: string | number,
    type: 'movie' | 'series' = 'movie',
    season: number = 1,
    episode: number = 1,
    imdbId?: string,
    options?: FetchSubtitlesOptions,
): Promise<SubtitleTrack[]> {
    if (!tmdbId && !imdbId) return [];

    try {
        const params = new URLSearchParams();
        if (tmdbId) params.set('tmdb_id', String(tmdbId));
        if (imdbId) params.set('imdb_id', imdbId);
        params.set('type', type);
        if (type === 'series') {
            params.set('season', String(season));
            params.set('episode', String(episode));
        }
        if (options?.source && options.source !== 'all') {
            params.set('source', options.source);
        }
        if (options?.refresh) {
            params.set('refresh', '1');
        }

        const res = await fetch(`/api/subtitles?${params.toString()}`);
        if (!res.ok) return [];

        const data: SubtitleSearchResponse = await res.json();
        const rawSubs = Array.isArray(data.subtitles) ? data.subtitles : [];

        // Deduplicate subtitle tracks
        const seenIds = new Set<string>();
        const seenUrls = new Set<string>();
        const uniqueSubs: SubtitleTrack[] = [];

        for (const sub of rawSubs) {
            if (!sub.id || !sub.url) continue;
            if (seenIds.has(sub.id) || seenUrls.has(sub.url)) continue;
            seenIds.add(sub.id);
            seenUrls.add(sub.url);
            uniqueSubs.push(sub);
        }

        return uniqueSubs;
    } catch (err) {
        console.warn('Failed to fetch subtitles:', err);
        return [];
    }
}

/**
 * Wrap any external .srt / .vtt / .zip subtitle URL with the backend VTT sanitizer proxy
 */
export function createProxySubtitleUrl(rawUrl: string): string {
    return `/api/subtitles/vtt?url=${encodeURIComponent(rawUrl.trim())}`;
}

/**
 * Convert raw SRT text to WebVTT format and return a Blob URL
 * Useful for user-uploaded custom local subtitles
 */
export function convertSrtToVttBlob(srtText: string): string {
    let clean = srtText.replace(/^\uFEFF/, '').replace(/\r\n|\r/g, '\n');
    // Strip ASS/SSA tags like {\lan8}, {\an8}, {\pos(...)}, {\c&H...}, {\b1}, etc.
    clean = clean.replace(/\{[^}\r\n]*\}/g, '');
    clean = clean.replace(/<\/?font[^>]*>/gi, '');

    let vtt = clean;

    if (!clean.trim().startsWith('WEBVTT')) {
        // Replace 00:00:00,000 -> 00:00:00.000
        const withDots = clean.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
        vtt = `WEBVTT\n\n${withDots.trim()}\n`;
    }

    const blob = new Blob([vtt], { type: 'text/vtt' });
    return URL.createObjectURL(blob);
}
