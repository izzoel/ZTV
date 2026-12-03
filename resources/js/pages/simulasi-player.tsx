import { useEffect, useRef, useState } from 'react';
import { Head, Link } from '@inertiajs/react';
import Hls from 'hls.js';
import { ArrowLeft, Play, RefreshCw, AlertCircle, CheckCircle2 } from 'lucide-react';
import { fetchMediaById } from '@/lib/tmdbService';
import { getTmdbIdForMedia, getSourceUrl } from '@/lib/streambertApi';
import { getZmcBaseUrl } from '@/lib/zmcApi';
import type { MediaItem } from '@/data/movies';

interface SimulasiPlayerProps {
    id?: string;
}

function extractStreamUrlFromResponse(payload: unknown): string | null {
    if (!payload) return null;
    if (typeof payload === 'string') {
        const trimmed = payload.trim();
        if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
            return trimmed;
        }
        return null;
    }
    if (typeof payload === 'object') {
        const obj = payload as Record<string, unknown>;
        const candidateKeys = [
            'm3u8_url',
            'stream_url',
            'video_url',
            'url',
            'link',
            'stream',
            'file',
        ];
        for (const key of candidateKeys) {
            const val = obj[key];
            if (
                typeof val === 'string' &&
                (val.startsWith('http://') || val.startsWith('https://'))
            ) {
                return val;
            }
        }
        if (obj.data) {
            return extractStreamUrlFromResponse(obj.data);
        }
        if (obj.result) {
            return extractStreamUrlFromResponse(obj.result);
        }
    }
    return null;
}

export default function SimulasiPlayer({
    id = 'tmdb-mov-27205',
}: SimulasiPlayerProps) {
    const videoRef = useRef<HTMLVideoElement>(null);
    const hlsRef = useRef<Hls | null>(null);

    const [mediaIdInput, setMediaIdInput] = useState<string>(id);
    const [media, setMedia] = useState<MediaItem | null>(null);
    const [baseUrl, setBaseUrl] = useState<string>(() => getZmcBaseUrl());

    const [isExtracting, setIsExtracting] = useState<boolean>(false);
    const [extractStatus, setExtractStatus] = useState<{
        type: 'idle' | 'loading' | 'success' | 'error';
        message: string;
    }>({ type: 'idle', message: 'Siap melakukan simulasi extract & putar.' });

    const [extractedUrl, setExtractedUrl] = useState<string>('');
    const [rawResponse, setRawResponse] = useState<string>('');
    const [playerError, setPlayerError] = useState<string | null>(null);

    // Load media metadata
    useEffect(() => {
        let active = true;
        fetchMediaById(mediaIdInput)
            .then((res) => {
                if (active && res) setMedia(res);
            })
            .catch(() => {
                // fallback handled below
            });
        return () => {
            active = false;
        };
    }, [mediaIdInput]);

    // Attach extractedUrl to the new minimal player (supports MP4 & HLS .m3u8)
    useEffect(() => {
        const video = videoRef.current;
        if (!video || !extractedUrl) return;

        setPlayerError(null);

        if (hlsRef.current) {
            hlsRef.current.destroy();
            hlsRef.current = null;
        }

        const isHls = extractedUrl.toLowerCase().includes('.m3u8');

        if (isHls && Hls.isSupported()) {
            const hls = new Hls({
                enableWorker: true,
                lowLatencyMode: true,
            });
            hls.loadSource(extractedUrl);
            hls.attachMedia(video);
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
                video.play().catch(() => {});
            });
            hls.on(Hls.Events.ERROR, (_event, data) => {
                if (data.fatal) {
                    setPlayerError(
                        `HLS Error: ${data.type} (${data.details})`,
                    );
                }
            });
            hlsRef.current = hls;
        } else {
            video.src = extractedUrl;
            video.load();
            video.play().catch(() => {});
        }

        return () => {
            if (hlsRef.current) {
                hlsRef.current.destroy();
                hlsRef.current = null;
            }
        };
    }, [extractedUrl]);

    const handleExtractAndPlay = async (targetId: string = mediaIdInput) => {
        setIsExtracting(true);
        setPlayerError(null);
        setRawResponse('');
        setExtractStatus({
            type: 'loading',
            message: 'Memanggil backend /api/zmc/send untuk extract link...',
        });

        try {
            const currentMedia =
                media && (media.id === targetId || String(media.tmdbId) === targetId)
                    ? media
                    : await Promise.race([
                          fetchMediaById(targetId).catch(() => null),
                          new Promise<null>((resolve) =>
                              setTimeout(() => resolve(null), 2500),
                          ),
                      ]);

            if (currentMedia) {
                setMedia(currentMedia);
            }

            const tmdbId = String(
                currentMedia?.tmdbId ||
                    getTmdbIdForMedia(targetId, currentMedia?.tmdbId) ||
                    targetId.replace(/\D/g, '') ||
                    '27205',
            );

            const mediaType = currentMedia?.type === 'series' ? 'series' : 'movie';
            const title = (currentMedia?.title || `TMDB ${tmdbId}`).toUpperCase();

            // Generate source watch/embed URL to pass as m3u8_url parameter to backend extractor
            const sourceWatchUrl = getSourceUrl(
                'vidsrc',
                mediaType,
                tmdbId,
                1,
                1,
                'e50914',
                'id',
            );

            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 12000);

            const res = await fetch('/api/zmc/send', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                signal: controller.signal,
                body: JSON.stringify({
                    base_url: baseUrl.trim(),
                    tmdb_id: tmdbId,
                    m3u8_url: sourceWatchUrl,
                    title,
                    enable_download: 'false',
                    test_download: 'false',
                    threads: '16',
                }),
            });

            clearTimeout(timeoutId);

            const rawText = await res.text();
            let json: Record<string, unknown> = {};
            try {
                json = JSON.parse(rawText);
            } catch {
                json = {
                    success: false,
                    message: `Respon bukan JSON (HTTP ${res.status})`,
                    raw: rawText.slice(0, 500),
                };
            }
            setRawResponse(JSON.stringify(json, null, 2));

            const foundUrl = extractStreamUrlFromResponse(json);

            if (json.success && foundUrl) {
                setExtractedUrl(foundUrl);
                setExtractStatus({
                    type: 'success',
                    message: 'Link berhasil di-extract dan dimuat ke player baru.',
                });
            } else if (foundUrl) {
                setExtractedUrl(foundUrl);
                setExtractStatus({
                    type: 'success',
                    message: 'Link ditemukan dari respon backend.',
                });
            } else {
                setExtractStatus({
                    type: 'error',
                    message:
                        (typeof json.message === 'string' && json.message) ||
                        `Backend tidak mengembalikan link stream (HTTP ${res.status}).`,
                });
            }
        } catch (err) {
            const msg =
                err instanceof Error ? err.message : 'Gagal menghubungi backend.';
            setExtractStatus({
                type: 'error',
                message: msg,
            });
        } finally {
            setIsExtracting(false);
        }
    };

    // Auto-extract saat halaman dibuka
    useEffect(() => {
        handleExtractAndPlay(id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return (
        <>
            <Head title="Simulasi Extract & Player Baru" />

            <div className="min-h-screen bg-slate-950 p-4 text-slate-100 sm:p-8">
                <div className="mx-auto max-w-4xl space-y-5">
                    {/* Header */}
                    <div className="flex items-center justify-between">
                        <Link
                            href="/"
                            className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                        >
                            <ArrowLeft className="h-4 w-4 text-red-500" />
                            <span>Kembali</span>
                        </Link>
                        <span className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs font-bold text-amber-300">
                            Simulasi Extract → Player Baru (Minimal)
                        </span>
                    </div>

                    {/* Control Form */}
                    <div className="space-y-3 rounded-2xl border border-white/10 bg-slate-900/80 p-4">
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div>
                                <label className="mb-1 block text-xs font-semibold text-slate-400">
                                    Media ID / TMDB ID
                                </label>
                                <input
                                    type="text"
                                    value={mediaIdInput}
                                    onChange={(e) =>
                                        setMediaIdInput(e.target.value)
                                    }
                                    placeholder="tmdb-mov-27205"
                                    className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-red-500 focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block text-xs font-semibold text-slate-400">
                                    Backend Extract URL
                                </label>
                                <input
                                    type="text"
                                    value={baseUrl}
                                    onChange={(e) => setBaseUrl(e.target.value)}
                                    placeholder="http://100.81.252.14:8080/extract"
                                    className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-red-500 focus:outline-none"
                                />
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <button
                                type="button"
                                onClick={() =>
                                    handleExtractAndPlay(mediaIdInput)
                                }
                                disabled={isExtracting}
                                className="inline-flex cursor-pointer items-center gap-2 rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-red-500 disabled:opacity-50"
                            >
                                {isExtracting ? (
                                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                    <Play className="h-3.5 w-3.5" />
                                )}
                                <span>
                                    {isExtracting
                                        ? 'Mengekstrak Link...'
                                        : 'Putar & Extract Link'}
                                </span>
                            </button>

                            {media && (
                                <span className="text-xs font-semibold text-slate-300">
                                    Film: <strong className="text-white">{media.title}</strong>
                                </span>
                            )}
                        </div>

                        {/* Status Banner */}
                        <div
                            className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs ${
                                extractStatus.type === 'success'
                                    ? 'border-emerald-500/30 bg-emerald-950/40 text-emerald-300'
                                    : extractStatus.type === 'error'
                                      ? 'border-red-500/30 bg-red-950/40 text-red-300'
                                      : extractStatus.type === 'loading'
                                        ? 'border-amber-500/30 bg-amber-950/40 text-amber-300'
                                        : 'border-white/10 bg-slate-950/60 text-slate-400'
                            }`}
                        >
                            {extractStatus.type === 'success' ? (
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                            ) : extractStatus.type === 'error' ? (
                                <AlertCircle className="h-4 w-4 shrink-0" />
                            ) : extractStatus.type === 'loading' ? (
                                <RefreshCw className="h-4 w-4 shrink-0 animate-spin" />
                            ) : (
                                <Play className="h-4 w-4 shrink-0 text-slate-500" />
                            )}
                            <span>{extractStatus.message}</span>
                        </div>
                    </div>

                    {/* NEW MINIMAL VIDEO PLAYER */}
                    <div className="overflow-hidden rounded-2xl border border-white/15 bg-black shadow-2xl">
                        <div className="relative aspect-video w-full bg-black">
                            {extractedUrl ? (
                                <video
                                    ref={videoRef}
                                    controls
                                    autoPlay
                                    playsInline
                                    className="h-full w-full object-contain"
                                    onError={() =>
                                        setPlayerError(
                                            'Video gagal diputar oleh browser (cek format/CORS URL).',
                                        )
                                    }
                                />
                            ) : (
                                <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-xs text-slate-400">
                                    {isExtracting
                                        ? 'Menunggu hasil extract dari backend...'
                                        : 'Belum ada link stream yang dimuat ke player.'}
                                </div>
                            )}
                        </div>
                        {playerError && (
                            <div className="border-t border-red-500/30 bg-red-950/50 px-4 py-2 text-xs text-red-300">
                                {playerError}
                            </div>
                        )}
                    </div>

                    {/* Manual / Extracted Link Display */}
                    <div className="space-y-2 rounded-2xl border border-white/10 bg-slate-900/60 p-4">
                        <label className="block text-xs font-semibold text-slate-400">
                            Link Stream Aktif di Player Baru (Hasil Extract / Uji Manual):
                        </label>
                        <input
                            type="text"
                            value={extractedUrl}
                            onChange={(e) => setExtractedUrl(e.target.value)}
                            placeholder="https://.../playlist.m3u8 atau .mp4"
                            className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 font-mono text-xs text-emerald-300 focus:border-emerald-500 focus:outline-none"
                        />

                        {rawResponse && (
                            <details className="pt-2">
                                <summary className="cursor-pointer text-xs font-semibold text-slate-400 hover:text-white">
                                    Lihat Raw Response Backend (/api/zmc/send)
                                </summary>
                                <pre className="mt-2 max-h-48 overflow-auto rounded-xl bg-black/70 p-3 font-mono text-[11px] text-slate-300">
                                    {rawResponse}
                                </pre>
                            </details>
                        )}
                    </div>
                </div>
            </div>
        </>
    );
}
