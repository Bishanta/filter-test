"use client";
import { useEffect, useRef, useState } from "react";

// ─── Render pipeline ────────────────────────────────────────────────────────
//  Layer 0 (base)    – sharp video  +  CSS filters (brightness / contrast / sat)
//  Layer 1 (smooth)  – blurred copy blended on top  →  skin softening
//  Layer 2 (glow)    – heavily blurred copy at "screen" composite  →  beauty glow
//  Layer 3 (vignette)– radial gradient drawn last  →  cinematic depth

function renderFrame(video, mainCanvas, smoothCanvas, glowCanvas, W, H, p) {
    if (video.readyState < 2) return;

    const ctx = mainCanvas.getContext("2d");
    const sCtx = smoothCanvas.getContext("2d");
    const gCtx = glowCanvas.getContext("2d");

    const { smoothing, brightness, contrast, warmth, glow, vignette } = p;

    // ── Layer 0: base frame with tone adjustments ──
    ctx.filter = `brightness(${brightness}) contrast(${contrast}) saturate(${warmth})`;
    ctx.drawImage(video, 0, 0, W, H);
    ctx.filter = "none";

    // ── Layer 1: skin smoothing (blur blend) ──
    if (smoothing > 0.02) {
        const blurPx = smoothing * 8;
        sCtx.filter = `blur(${blurPx}px) brightness(${brightness}) saturate(${warmth})`;
        sCtx.drawImage(video, 0, 0, W, H);
        sCtx.filter = "none";

        ctx.globalAlpha = smoothing * 0.65;
        ctx.drawImage(smoothCanvas, 0, 0, W, H);
        ctx.globalAlpha = 1;
    }

    // ── Layer 2: soft glow ("screen" composite) ──
    if (glow > 0.02) {
        gCtx.filter = `blur(${glow * 20}px) brightness(1.15)`;
        gCtx.drawImage(video, 0, 0, W, H);
        gCtx.filter = "none";

        ctx.save();
        ctx.globalCompositeOperation = "screen";
        ctx.globalAlpha = glow * 0.35;
        ctx.drawImage(glowCanvas, 0, 0, W, H);
        ctx.restore();
    }

    // ── Layer 3: vignette ──
    if (vignette > 0.02) {
        const grad = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.85);
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(1, `rgba(0,0,0,${vignette * 0.75})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);
    }
}

// ─── Param config ─────────────────────────────────────────────────────────
const PARAMS = [
    { key: "smoothing", label: "Smooth", icon: "◌", min: 0, max: 1, step: 0.01, default: 0.35 },
    { key: "brightness", label: "Brightness", icon: "☀", min: 0.75, max: 1.5, step: 0.01, default: 1.08 },
    { key: "contrast", label: "Contrast", icon: "◑", min: 0.7, max: 1.4, step: 0.01, default: 1.02 },
    { key: "warmth", label: "Warmth", icon: "♨", min: 0.7, max: 1.6, step: 0.02, default: 1.15 },
    { key: "glow", label: "Glow", icon: "✦", min: 0, max: 1, step: 0.01, default: 0.18 },
    { key: "vignette", label: "Vignette", icon: "⬡", min: 0, max: 1, step: 0.01, default: 0.25 },
];

const DEFAULT_PARAMS = Object.fromEntries(PARAMS.map(p => [p.key, p.default]));

// ─── Component ────────────────────────────────────────────────────────────
export default function TouchUpFilter() {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const smoothRef = useRef(null);   // offscreen: smoothing layer
    const glowRef = useRef(null);   // offscreen: glow layer
    const animRef = useRef(null);
    const paramsRef = useRef({ ...DEFAULT_PARAMS });
    const [params, setParams] = useState({ ...DEFAULT_PARAMS });
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(null);
    const [comparing, setComparing] = useState(false);
    const comparingRef = useRef(false);

    useEffect(() => {
        let active = true;

        const start = async () => {
            let stream;
            try {
                stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
                });
            } catch (e) {
                if (active) setError("Camera access denied. Please allow camera permissions and reload.");
                return;
            }

            if (!active) { stream.getTracks().forEach(t => t.stop()); return; }

            const video = videoRef.current;
            video.srcObject = stream;

            try {
                await video.play();
            } catch {
                // Interrupted by unmount — not a real error
                return;
            }

            if (!active) return;

            const W = video.videoWidth || 1280;
            const H = video.videoHeight || 720;

            canvasRef.current.width = W;
            canvasRef.current.height = H;

            const mkOff = () => { const c = document.createElement("canvas"); c.width = W; c.height = H; return c; };
            smoothRef.current = mkOff();
            glowRef.current = mkOff();

            setReady(true);

            const loop = () => {
                if (!active) return;

                if (comparingRef.current) {
                    const ctx = canvasRef.current.getContext("2d");
                    ctx.drawImage(video, 0, 0, W, H);
                } else {
                    renderFrame(video, canvasRef.current, smoothRef.current, glowRef.current, W, H, paramsRef.current);
                }

                animRef.current = requestAnimationFrame(loop);
            };
            loop();
        };

        start();
        return () => {
            active = false;
            cancelAnimationFrame(animRef.current);
            const video = videoRef.current;
            if (video?.srcObject) {
                video.srcObject.getTracks().forEach(t => t.stop());
                video.srcObject = null;
            }
        };
    }, []);

    const updateParam = (key, val) => {
        const next = { ...paramsRef.current, [key]: val };
        paramsRef.current = next;
        setParams({ ...next });
    };

    const resetAll = () => {
        paramsRef.current = { ...DEFAULT_PARAMS };
        setParams({ ...DEFAULT_PARAMS });
    };

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-zinc-950 gap-6 py-10">
            {/* ── Camera view ── */}
            <div className="relative overflow-hidden rounded-[3rem] border-8 border-white/10 shadow-2xl">
                <video ref={videoRef} playsInline muted className="hidden" />
                <canvas
                    ref={canvasRef}
                    className="scale-x-[-1] block w-[800px]"
                    style={{ height: "450px" }}
                />

                {/* Loading overlay */}
                {!ready && !error && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-zinc-900 text-white/40">
                        <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-white/60 animate-spin" />
                        <span className="text-sm tracking-widest uppercase">Initialising camera</span>
                    </div>
                )}

                {/* Error overlay */}
                {error && (
                    <div className="absolute inset-0 flex items-center justify-center bg-zinc-900 border border-red-500/20 rounded-[3rem]">
                        <p className="text-red-400 text-sm px-8 text-center">{error}</p>
                    </div>
                )}

                {/* Compare badge */}
                {comparing && (
                    <div className="absolute inset-0 flex items-end justify-center pb-5 pointer-events-none">
                        <span className="bg-black/60 backdrop-blur text-white/60 text-xs tracking-widest uppercase px-3 py-1 rounded-full border border-white/10">
                            Before
                        </span>
                    </div>
                )}

                {/* Compare button */}
                {ready && (
                    <button
                        onPointerDown={() => { comparingRef.current = true; setComparing(true); }}
                        onPointerUp={() => { comparingRef.current = false; setComparing(false); }}
                        onPointerLeave={() => { comparingRef.current = false; setComparing(false); }}
                        className="absolute bottom-3 right-3 bg-black/50 backdrop-blur border border-white/10 text-white/50 hover:text-white text-xs px-3 py-1.5 rounded-full tracking-wider uppercase transition select-none"
                    >
                        Hold to compare
                    </button>
                )}
            </div>

            {/* ── Controls panel ── */}
            {ready && (
                <div className="bg-white/5 border border-white/8 rounded-3xl p-6 backdrop-blur-md"
                    style={{ width: "800px" }}
                >
                    {/* Header */}
                    <div className="flex items-center justify-between mb-6">
                        <div>
                            <h2 className="text-white font-semibold tracking-wide">Touch Up</h2>
                            <p className="text-white/30 text-xs mt-0.5">Real-time beauty adjustments</p>
                        </div>
                        <button
                            onClick={resetAll}
                            className="text-white/30 hover:text-white/60 text-xs tracking-widest uppercase transition border border-white/10 hover:border-white/20 px-3 py-1.5 rounded-full"
                        >
                            Reset
                        </button>
                    </div>

                    {/* Sliders grid */}
                    <div className="grid grid-cols-3 gap-x-8 gap-y-5">
                        {PARAMS.map(({ key, label, icon, min, max, step }) => {
                            const val = params[key];
                            const pct = ((val - min) / (max - min)) * 100;
                            return (
                                <div key={key} className="flex flex-col gap-2">
                                    <div className="flex items-center justify-between">
                                        <span className="text-white/60 text-xs tracking-wider flex items-center gap-1.5">
                                            <span className="opacity-50">{icon}</span> {label}
                                        </span>
                                        <span className="text-white/30 text-[11px] tabular-nums">{val.toFixed(2)}</span>
                                    </div>
                                    <div className="relative h-1.5 bg-white/10 rounded-full">
                                        {/* filled track */}
                                        <div
                                            className="absolute left-0 top-0 h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-400"
                                            style={{ width: `${pct}%` }}
                                        />
                                        <input
                                            type="range"
                                            min={min} max={max} step={step}
                                            value={val}
                                            onChange={e => updateParam(key, parseFloat(e.target.value))}
                                            className="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
                                        />
                                        {/* thumb dot */}
                                        <div
                                            className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow-md pointer-events-none"
                                            style={{ left: `calc(${pct}% - 6px)` }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Effect legend */}
                    <div className="mt-6 pt-5 border-t border-white/5 grid grid-cols-3 gap-3">
                        {[
                            { label: "Smooth", desc: "Gaussian blur skin blend" },
                            { label: "Glow", desc: "Screened soft-light layer" },
                            { label: "Warmth", desc: "Saturation + hue shift" },
                        ].map(({ label, desc }) => (
                            <div key={label} className="flex gap-2 items-start">
                                <div className="w-1 h-1 rounded-full bg-indigo-400 mt-1.5 flex-shrink-0" />
                                <div>
                                    <p className="text-white/50 text-xs font-medium">{label}</p>
                                    <p className="text-white/20 text-[10px]">{desc}</p>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}