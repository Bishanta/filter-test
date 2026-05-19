"use client";
import { useEffect, useRef, useState } from "react";

// ─── Frequency Separation Retouching ─────────────────────────────────────────
//
// The same technique used in professional photo retouching (Facetune, Lightroom
// healing brush, Photoshop frequency separation) adapted for real-time canvas.
//
// Core idea:
//   orig      = low_freq  +  high_freq
//   low_freq  = Gaussian-blurred copy  (colour, tone, large-area variation)
//   high_freq = orig − low_freq        (skin texture, pores, fine detail)
//
// We correct ONLY the low-frequency (colour) layer, then recombine:
//   result = modified_low  +  high_freq × (1 − smooth)
//
// Because high_freq carries all the skin texture, the output looks natural —
// not blurred.  The smooth slider governs how much high-freq is kept (0 = all,
// 1 = none), which suppresses dark spots / scars that live in that domain.
//
// Blemish correction (low-freq layer):
//   Pimples and acne are redder than surrounding skin.  In the low-freq domain
//   this appears as an elevated r/g ratio.  We clamp that ratio toward the
//   natural skin ceiling (~1.45) to neutralise redness without touching
//   neighbouring pixels.

// ─── retouch ─────────────────────────────────────────────────────────────────
// origData and lowData are plain Uint8ClampedArrays from getImageData.
// We write the result back into origData in-place (safe: each pixel i is read
// before it is written, and no other pixel reads position i after).
function retouch(origData, lowData, blemish, smooth) {
    const bStr     = blemish * 0.92;   // blemish correction strength
    const hpRetain = 1 - smooth;       // fraction of high-freq texture to keep

    for (let i = 0; i < origData.length; i += 4) {
        const or = origData[i], og = origData[i + 1], ob = origData[i + 2];
        let   lr = lowData[i],  lg = lowData[i + 1],  lb = lowData[i + 2];

        // ── Blemish: clamp excess redness in the low-freq colour layer ──
        // Skin-tone gate: warm pixel, red-dominant, not too dark or shadowed.
        if (bStr > 0.02 && lr > 65 && lg > 38 && lb > 18 && lr > lg && lr > lb) {
            // Natural skin sits below r/g ≈ 1.45.  Blemishes spike this ratio.
            const rg = lr / (lg + 1);
            if (rg > 1.45) {
                lr = (lr - (lr - lg * 1.45) * bStr) | 0;
            }
        }

        // ── Frequency recombination ──
        // high_freq = orig − original_low  (can be negative → signed offset)
        const hr = or - lowData[i];
        const hg = og - lowData[i + 1];
        const hb = ob - lowData[i + 2];

        origData[i]     = Math.min(255, Math.max(0, (lr + hr * hpRetain) | 0));
        origData[i + 1] = Math.min(255, Math.max(0, (lg + hg * hpRetain) | 0));
        origData[i + 2] = Math.min(255, Math.max(0, (lb + hb * hpRetain) | 0));
        // alpha unchanged
    }
}

// ─── renderFrame ─────────────────────────────────────────────────────────────
function renderFrame(video, mainCanvas, lowCanvas, glowCanvas, W, H, p) {
    if (video.readyState < 2) return;

    const ctx  = mainCanvas.getContext("2d");
    const lCtx = lowCanvas.getContext("2d");
    const gCtx = glowCanvas.getContext("2d");

    const { smoothing, blemish, brightness, contrast, warmth, glow, vignette } = p;

    const toneCSS = `brightness(${brightness}) contrast(${contrast}) saturate(${warmth})`;

    // ── Base frame with global tone adjustments ──
    ctx.filter = toneCSS;
    ctx.drawImage(video, 0, 0, W, H);
    ctx.filter = "none";

    // ── Frequency separation retouching ──
    if (blemish > 0.02 || smoothing > 0.02) {
        // Low-frequency layer: same tone curve + blur.
        // Blur radius must be large enough to span a blemish (10–20 px typical)
        // so the neighbourhood average is a clean skin reference.
        const blurPx = Math.max(blemish * 14 + 4, smoothing * 8 + 2);

        lCtx.filter = `blur(${blurPx}px) ${toneCSS}`;
        lCtx.drawImage(video, 0, 0, W, H);
        lCtx.filter = "none";

        const origImgData = ctx.getImageData(0, 0, W, H);
        const lowImgData  = lCtx.getImageData(0, 0, W, H);

        retouch(origImgData.data, lowImgData.data, blemish, smoothing);
        ctx.putImageData(origImgData, 0, 0);
    }

    // ── Soft glow ("screen" composite) ──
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

    // ── Vignette ──
    if (vignette > 0.02) {
        const grad = ctx.createRadialGradient(W / 2, H / 2, H * 0.25, W / 2, H / 2, H * 0.85);
        grad.addColorStop(0, "rgba(0,0,0,0)");
        grad.addColorStop(1, `rgba(0,0,0,${vignette * 0.75})`);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, W, H);
    }
}

// ─── Param config ─────────────────────────────────────────────────────────────
const PARAMS = [
    { key: "blemish",    label: "Blemish",    icon: "◎", min: 0,    max: 1,   step: 0.01, default: 0.55 },
    { key: "smoothing",  label: "Smooth",     icon: "◌", min: 0,    max: 1,   step: 0.01, default: 0.30 },
    { key: "brightness", label: "Brightness", icon: "☀", min: 0.75, max: 1.5, step: 0.01, default: 1.08 },
    { key: "contrast",   label: "Contrast",   icon: "◑", min: 0.7,  max: 1.4, step: 0.01, default: 1.02 },
    { key: "warmth",     label: "Warmth",     icon: "♨", min: 0.7,  max: 1.6, step: 0.02, default: 1.15 },
    { key: "glow",       label: "Glow",       icon: "✦", min: 0,    max: 1,   step: 0.01, default: 0.18 },
    { key: "vignette",   label: "Vignette",   icon: "⬡", min: 0,    max: 1,   step: 0.01, default: 0.25 },
];

const DEFAULT_PARAMS = Object.fromEntries(PARAMS.map(p => [p.key, p.default]));

// ─── Component ────────────────────────────────────────────────────────────────
export default function TouchUpFilter() {
    const videoRef  = useRef(null);
    const canvasRef = useRef(null);
    const lowRef    = useRef(null);  // offscreen: low-frequency layer
    const glowRef   = useRef(null);  // offscreen: glow layer
    const animRef   = useRef(null);
    const paramsRef = useRef({ ...DEFAULT_PARAMS });
    const [params, setParams] = useState({ ...DEFAULT_PARAMS });
    const [ready, setReady]   = useState(false);
    const [error, setError]   = useState(null);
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
            } catch {
                if (active) setError("Camera access denied. Please allow camera permissions and reload.");
                return;
            }

            if (!active) { stream.getTracks().forEach(t => t.stop()); return; }

            const video = videoRef.current;
            video.srcObject = stream;

            try { await video.play(); } catch { return; }
            if (!active) return;

            const W = video.videoWidth  || 1280;
            const H = video.videoHeight || 720;

            canvasRef.current.width  = W;
            canvasRef.current.height = H;

            const mkOff = () => {
                const c = document.createElement("canvas");
                c.width = W; c.height = H;
                return c;
            };
            lowRef.current  = mkOff();
            glowRef.current = mkOff();

            setReady(true);

            const loop = () => {
                if (!active) return;
                if (comparingRef.current) {
                    canvasRef.current.getContext("2d").drawImage(video, 0, 0, W, H);
                } else {
                    renderFrame(
                        video,
                        canvasRef.current,
                        lowRef.current,
                        glowRef.current,
                        W, H,
                        paramsRef.current,
                    );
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

                {!ready && !error && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-zinc-900 text-white/40">
                        <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-white/60 animate-spin" />
                        <span className="text-sm tracking-widest uppercase">Initialising camera</span>
                    </div>
                )}

                {error && (
                    <div className="absolute inset-0 flex items-center justify-center bg-zinc-900 border border-red-500/20 rounded-[3rem]">
                        <p className="text-red-400 text-sm px-8 text-center">{error}</p>
                    </div>
                )}

                {comparing && (
                    <div className="absolute inset-0 flex items-end justify-center pb-5 pointer-events-none">
                        <span className="bg-black/60 backdrop-blur text-white/60 text-xs tracking-widest uppercase px-3 py-1 rounded-full border border-white/10">
                            Before
                        </span>
                    </div>
                )}

                {ready && (
                    <button
                        onPointerDown={() => { comparingRef.current = true;  setComparing(true);  }}
                        onPointerUp={()   => { comparingRef.current = false; setComparing(false); }}
                        onPointerLeave={() => { comparingRef.current = false; setComparing(false); }}
                        className="absolute bottom-3 right-3 bg-black/50 backdrop-blur border border-white/10 text-white/50 hover:text-white text-xs px-3 py-1.5 rounded-full tracking-wider uppercase transition select-none"
                    >
                        Hold to compare
                    </button>
                )}
            </div>

            {/* ── Controls panel ── */}
            {ready && (
                <div
                    className="bg-white/5 border border-white/8 rounded-3xl p-6 backdrop-blur-md"
                    style={{ width: "800px" }}
                >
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
                                        <div
                                            className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white shadow-md pointer-events-none"
                                            style={{ left: `calc(${pct}% - 6px)` }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div className="mt-6 pt-5 border-t border-white/5 grid grid-cols-3 gap-3">
                        {[
                            { label: "Blemish", desc: "Freq-sep colour correction — removes redness without softening texture" },
                            { label: "Smooth",  desc: "High-freq attenuation — suppresses dark spots and scars" },
                            { label: "Glow",    desc: "Screened soft-light layer" },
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
