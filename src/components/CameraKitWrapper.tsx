import { useCallback, useEffect, useRef, useState } from 'react';
import { bootstrapCameraKit, createMediaStreamSource, Transform2D } from '@snap/camera-kit';
import { CAMERAKIT_CONFIG } from '../config/camerakit';

export const CameraKitWrapper = () => {
    const containerRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const sessionRef = useRef<any>(null);
    const cameraKitRef = useRef<any>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const sourceRef = useRef<any>(null);
    const lastRenderSizeRef = useRef<{ width: number; height: number } | null>(null);

    const [error, setError] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [facingMode, setFacingMode] = useState<'user' | 'environment'>('environment');
    const [isSessionReady, setIsSessionReady] = useState(false);
    const [isStreamReady, setIsStreamReady] = useState(false);

    const handleFlipCamera = () => {
        setFacingMode(prev => prev === 'user' ? 'environment' : 'user');
    };

    const computeRenderSize = useCallback(() => {
        if (!containerRef.current) return null;
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        let targetWidth = Math.round(rect.width * dpr);
        let targetHeight = Math.round(rect.height * dpr);

        const MAX_DIMENSION = 1920;
        const maxSide = Math.max(targetWidth, targetHeight);
        if (maxSide > MAX_DIMENSION) {
            const scale = MAX_DIMENSION / maxSide;
            targetWidth = Math.round(targetWidth * scale);
            targetHeight = Math.round(targetHeight * scale);
        }

        targetWidth = Math.max(2, targetWidth - (targetWidth % 2));
        targetHeight = Math.max(2, targetHeight - (targetHeight % 2));

        return { width: targetWidth, height: targetHeight };
    }, []);

    const syncRenderSize = useCallback(async (source: any, force = false) => {
        if (!source) return;
        const size = computeRenderSize();
        if (!size) return;

        const prev = lastRenderSizeRef.current;
        if (!force && prev && prev.width === size.width && prev.height === size.height) {
            return;
        }

        try {
            await source.setRenderSize(size.width, size.height);
            lastRenderSizeRef.current = size;
        } catch (err) {
            console.warn('Failed to update render size:', err);
        }
    }, [computeRenderSize]);

    // Initialize CameraKit and Session
    useEffect(() => {
        let isMounted = true;
        let session: any;

        const initCameraKit = async () => {
            try {
                const apiToken = CAMERAKIT_CONFIG.API_TOKEN;
                // @ts-ignore
                if (apiToken === 'YOUR_API_TOKEN_HERE' || !apiToken) {
                    console.warn('Camera Kit: Please provide a valid API Token.');
                    if (isMounted) setError('Please configure your API Token in src/config/camerakit.ts');
                    return;
                }

                const cameraKit = await bootstrapCameraKit({ apiToken });
                cameraKitRef.current = cameraKit;
                if (!isMounted || !canvasRef.current) return;

                const initialSize = computeRenderSize();
                if (initialSize) {
                    canvasRef.current.width = initialSize.width;
                    canvasRef.current.height = initialSize.height;
                }

                session = await cameraKit.createSession({ liveRenderTarget: canvasRef.current });
                sessionRef.current = session;

                if (!isMounted) {
                    session.pause();
                    return;
                }

                session.events.addEventListener('error', (event: any) => {
                    console.error('Camera Kit Session Error:', event.detail.error);
                    if (isMounted) setError(event.detail.error.message);
                });

                if (isMounted) {
                    setIsSessionReady(true);
                }
            } catch (err: any) {
                console.error('Camera Kit Initialization Error:', err);
                if (isMounted) setError(err.message || 'Failed to initialize Camera Kit');
            }
        };

        initCameraKit();

        return () => {
            isMounted = false;
            if (sessionRef.current) {
                sessionRef.current.pause();
            }
        };
    }, [computeRenderSize]);

    // Camera Stream Effect
    useEffect(() => {
        if (!isSessionReady || !sessionRef.current) return;
        let isMounted = true;

        const initStream = async () => {
            try {
                if (streamRef.current) {
                    streamRef.current.getTracks().forEach(track => track.stop());
                }

                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { facingMode }
                });

                if (!isMounted) {
                    stream.getTracks().forEach(track => track.stop());
                    return;
                }

                streamRef.current = stream;

                const source = createMediaStreamSource(stream, {
                    transform: facingMode === 'user' ? Transform2D.MirrorX : undefined,
                    cameraType: facingMode
                });
                sourceRef.current = source;

                await sessionRef.current.setSource(source);
                await syncRenderSize(source, true);
                await sessionRef.current.play();
                await syncRenderSize(source, true);

                await new Promise<void>(resolve =>
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
                );

                if (isMounted) {
                    setIsStreamReady(true);
                }
            } catch (err: any) {
                console.error('Camera Stream Error:', err);
                if (isMounted) setError(err.message || 'Failed to start camera stream');
            }
        };

        initStream();

        return () => {
            isMounted = false;
            sourceRef.current = null;
            lastRenderSizeRef.current = null;
            if (streamRef.current) {
                streamRef.current.getTracks().forEach(track => track.stop());
            }
        };
    }, [facingMode, isSessionReady, syncRenderSize]);

    // Keep render buffer aligned with visible viewport (handles mobile browser toolbars & rotation)
    useEffect(() => {
        let resizeTimer: ReturnType<typeof setTimeout> | null = null;

        const handleResize = () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (sourceRef.current) {
                    syncRenderSize(sourceRef.current);
                }
            }, 150);
        };

        const observer = typeof ResizeObserver !== 'undefined' && containerRef.current
            ? new ResizeObserver(handleResize)
            : null;
        if (observer && containerRef.current) {
            observer.observe(containerRef.current);
        }

        window.visualViewport?.addEventListener('resize', handleResize);
        window.addEventListener('orientationchange', handleResize);

        return () => {
            if (resizeTimer) clearTimeout(resizeTimer);
            observer?.disconnect();
            window.visualViewport?.removeEventListener('resize', handleResize);
            window.removeEventListener('orientationchange', handleResize);
        };
    }, [syncRenderSize]);

    // Lens Apply Effect
    useEffect(() => {
        if (!isSessionReady || !isStreamReady || !cameraKitRef.current || !sessionRef.current) return;
        let isMounted = true;

        const applyLens = async () => {
            try {
                if (isMounted) setIsLoading(true);

                if (sessionRef.current.removeLens) {
                    await sessionRef.current.removeLens();
                }

                const lensId = CAMERAKIT_CONFIG.DEFAULT_LENS_ID;
                const lens = await cameraKitRef.current.lensRepository.loadLens(lensId, CAMERAKIT_CONFIG.GROUP_ID);

                if (!isMounted) return;

                await sessionRef.current.applyLens(lens);

                if (isMounted) setIsLoading(false);
            } catch (e) {
                console.error('Failed to apply lens:', e);
                if (isMounted) {
                    setIsLoading(false);
                }
            }
        };

        applyLens();

        return () => {
            isMounted = false;
        };
    }, [isSessionReady, isStreamReady]);

    if (error) {
        return (
            <div className="flex flex-col justify-center items-center h-[100dvh] text-red-600 bg-[#1a1a1a] p-5 text-center">
                <h2 className="text-2xl font-bold mb-4">{error}</h2>
                <button
                    onClick={() => window.location.reload()}
                    className="px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors"
                >
                    Retry
                </button>
            </div>
        );
    }

    return (
        <div
            ref={containerRef}
            className="fixed inset-0 w-full h-[100dvh] bg-black overflow-hidden select-none touch-none"
        >
            <canvas
                ref={canvasRef}
                id="CameraKit-AR-Canvas"
                className="block w-full h-full touch-none"
            />

            {/* Loading Overlay */}
            {isLoading && (
                <div className="fixed inset-0 bg-black/30 backdrop-blur-[2px] flex flex-col justify-center items-center z-[2000] text-white">
                    <div className="w-[50px] h-[50px] border-[5px] border-white/30 border-t-white rounded-full animate-spin mb-5"></div>
                </div>
            )}

            {/* UI Overlay: pointer-events-none on wrappers so taps pass straight to the AR canvas */}
            <div className="absolute inset-0 pointer-events-none z-10 font-sans">
                <div className="flex justify-end p-4 pointer-events-none">
                    <button
                        className="w-12 h-12 p-0 rounded-full bg-black/40 backdrop-blur-md border-none flex items-center justify-center text-white cursor-pointer pointer-events-auto transition-all active:scale-95"
                        aria-label="Flip Camera"
                        onClick={handleFlipCamera}
                    >
                        <svg viewBox="0 0 24 24" className="w-6 h-6 fill-current">
                            <path d="M20 4h-3.17L15 2H9L7.17 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-5 11.5V13H9v2.5L5.5 12 9 8.5V11h6V8.5l3.5 3.5-3.5 3.5z" />
                        </svg>
                    </button>
                </div>
            </div>
        </div>
    );
};
