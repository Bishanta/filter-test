"use client";
import { useEffect, useRef, useState } from "react";

// ─── Landmark index groups ─────────────────────────────────────────────────

// Outer lip silhouette (left corner → upper → right corner → lower → back)
const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];

// Inner mouth opening boundary (used to punch out lipstick from interior)
const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];

// Upper eyelid arcs (right eye then left eye in image space)
const R_EYE_TOP = [246, 161, 160, 159, 158, 157, 173];
const L_EYE_TOP = [466, 388, 387, 386, 385, 384, 398];

// Iris centres – only available with refineLandmarks: true
const R_IRIS = 468;
const L_IRIS = 473;

// Cheek apple landmarks (used as blush centre)
const R_CHEEK = 50;
const L_CHEEK = 280;

// ─── Canvas helpers ────────────────────────────────────────────────────────
const lp = (L, i, W, H) => [L[i].x * W, L[i].y * H];
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Trace a polyline (optionally closed) onto ctx */
function tracePath(ctx, pts, close = false) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    if (close) ctx.closePath();
}

/**
 * Linearly interpolate extra points so lashes are evenly spaced regardless
 * of how far apart the raw MediaPipe lid landmarks are.
 */
function densify(pts, spacing) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
        const [x1, y1] = pts[i], [x2, y2] = pts[i + 1];
        const d = Math.hypot(x2 - x1, y2 - y1);
        const n = Math.max(1, Math.floor(d / spacing));
        for (let s = 0; s < n; s++) {
            const t = s / n;
            out.push([x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]);
        }
    }
    out.push(pts[pts.length - 1]);
    return out;
}

// ─── Head-turn yaw helpers ─────────────────────────────────────────────────
function getYawFactors(L, yawStart, yawFull) {
    const yaw = L[127].z - L[356].z;
    const rFactor = Math.max(0, Math.min(1, (yaw - yawStart) / (yawFull - yawStart)));
    const lFactor = Math.max(0, Math.min(1, (-yaw - yawStart) / (yawFull - yawStart)));
    return { rFactor, lFactor };
}

// ─── Drawing layers ────────────────────────────────────────────────────────

/**
 * FOUNDATION — overlapping soft elliptical blobs at key face zones.
 * No face-oval clip at all: every blob fades to transparent at its edge,
 * so there is never a hard boundary visible when the head turns.
 */
function drawFoundation(ctx, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));

    // [landmarkIndex, rx / faceW, ry / faceW, peak alpha multiplier]
    const zones = [
        [10, 0.46, 0.28, 0.13],   // forehead top
        [151, 0.40, 0.24, 0.14],   // forehead mid
        [6, 0.24, 0.20, 0.11],   // nose bridge
        [152, 0.32, 0.24, 0.12],   // chin
        [50, 0.30, 0.24, 0.15],   // right cheek apple
        [280, 0.30, 0.24, 0.15],   // left cheek apple
        [234, 0.22, 0.20, 0.10],   // right jaw edge
        [454, 0.22, 0.20, 0.10],   // left jaw edge
        [226, 0.20, 0.16, 0.09],   // under right eye
        [446, 0.20, 0.16, 0.09],   // under left eye
    ];

    for (const [idx, rxR, ryR, alphaM] of zones) {
        const [cx, cy] = lp(L, idx, W, H);
        const rx = faceW * rxR;
        const ry = faceW * ryR;

        const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        grd.addColorStop(0, `rgba(218, 178, 148, ${opacity * alphaM})`);
        grd.addColorStop(0.45, `rgba(213, 173, 143, ${opacity * alphaM * 0.55})`);
        grd.addColorStop(1, `rgba(208, 168, 138, 0)`);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.scale(rx, ry);
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fillStyle = grd;
        ctx.fill();
        ctx.restore();
    }
}

/**
 * BLUSH — two soft elliptical rose gradients on the cheek apples.
 * Ellipses are tilted slightly inward to follow cheekbone contour.
 */
function drawBlush(ctx, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));

    const blushAt = (lmIdx, tiltSign) => {
        const [cx, cy] = lp(L, lmIdx, W, H);
        const rx = faceW * 0.21;
        const ry = rx * 0.52;
        const tilt = tiltSign * 0.18; // slight inward lean

        const grd = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
        grd.addColorStop(0, `rgba(208, 78, 68, ${opacity * 0.22})`);
        grd.addColorStop(0.40, `rgba(212, 88, 72, ${opacity * 0.13})`);
        grd.addColorStop(1, `rgba(212, 88, 72, 0)`);

        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(tilt);
        ctx.scale(rx, ry);
        ctx.beginPath();
        ctx.arc(0, 0, 1, 0, Math.PI * 2);
        ctx.fillStyle = grd;
        ctx.fill();
        ctx.restore();
    };

    blushAt(R_CHEEK, 1);
    blushAt(L_CHEEK, -1);
}

/**
 * LIPSTICK — deep burgundy-red fill on the outer lip shape.
 * Uses an offscreen canvas to punch out the inner mouth opening cleanly,
 * then composites onto the main canvas at the desired opacity.
 * A subtle highlight at the Cupid's bow gives dimension.
 */
function drawLipstick(mainCtx, lipCanvas, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const lCtx = lipCanvas.getContext("2d");
    lCtx.clearRect(0, 0, W, H);

    // Fill outer lip silhouette
    tracePath(lCtx, LIPS_OUTER.map(i => lp(L, i, W, H)), true);
    lCtx.fillStyle = "rgb(145, 22, 32)";
    lCtx.fill();

    // Punch out the inner mouth opening (destination-out erases from the lip layer,
    // not from the video frame, because this happens on lipCanvas only)
    tracePath(lCtx, LIPS_INNER.map(i => lp(L, i, W, H)), true);
    lCtx.globalCompositeOperation = "destination-out";
    lCtx.fillStyle = "black";
    lCtx.fill();
    lCtx.globalCompositeOperation = "source-over";

    // Subtle specular highlight on upper lip (Cupid's bow area)
    const top = lp(L, 0, W, H);   // top of Cupid's bow
    const bot = lp(L, 17, W, H);   // centre of lower lip
    const hlX = (top[0] + bot[0]) * 0.5;
    const hlY = top[1] + (bot[1] - top[1]) * 0.22;
    const hlR = dist(top, bot) * 0.20;
    const hlG = lCtx.createRadialGradient(hlX, hlY, 0, hlX, hlY, hlR);
    hlG.addColorStop(0, "rgba(255,155,155,0.28)");
    hlG.addColorStop(1, "rgba(255,155,155,0)");
    lCtx.beginPath();
    lCtx.arc(hlX, hlY, hlR, 0, Math.PI * 2);
    lCtx.fillStyle = hlG;
    lCtx.fill();

    // Composite the finished lip layer onto the video frame
    mainCtx.save();
    mainCtx.globalAlpha = opacity * 0.88;
    mainCtx.drawImage(lipCanvas, 0, 0);
    mainCtx.restore();
}

/**
 * EYELINER — three layered passes for a kohl/painted look:
 *   1. Wide, heavily blurred smudge base  (soft shadow depth)
 *   2. Medium blur mid-line               (painted body)
 *   3. Sharp precise line on top          (defined edge)
 * Each pass also draws the flicked wing at matching width/blur.
 */
function drawEyeliner(ctx, L, W, H, opacity, yawStart, yawFull) {
    if (opacity < 0.01) return;

    const { rFactor, lFactor } = getYawFactors(L, yawStart, yawFull);
    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));
    const base = Math.max(1, faceW * 0.006);

    const liner = (topIdx, fadeFactor) => {
        if (fadeFactor >= 1) return;
        const pts = topIdx.map(i => lp(L, i, W, H));
        const fadeAlpha = 1 - fadeFactor;

        // Pre-compute wing endpoint once
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        let dx = last[0] - prev[0], dy = last[1] - prev[1];
        const d = Math.hypot(dx, dy) || 1;
        dx /= d; dy /= d;
        const wl = faceW * 0.022 * opacity;
        const wx = last[0] + dx * wl;
        const wy = last[1] + dy * wl - wl * 0.50;

        const pass = (blurPx, lineW, passAlpha) => {
            ctx.save();
            ctx.globalAlpha = fadeAlpha * passAlpha;
            ctx.filter = blurPx > 0 ? `blur(${blurPx.toFixed(1)}px)` : 'none';
            ctx.strokeStyle = 'rgb(8, 3, 5)';
            ctx.lineWidth = lineW;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';

            tracePath(ctx, pts);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(last[0], last[1]);
            ctx.lineTo(wx, wy);
            ctx.lineWidth = lineW * 0.55;
            ctx.stroke();

            ctx.filter = 'none';
            ctx.restore();
        };

        // Layer 1 — broad smudge
        pass(base * 2.8, base * 4.5, opacity * 0.20);
        // Layer 2 — soft body
        pass(base * 1.0, base * 2.2, opacity * 0.35);
        // Layer 3 — sharp edge
        pass(0, base, opacity * 0.72 + 0.28);
    };

    liner(R_EYE_TOP, rFactor);
    liner(L_EYE_TOP, lFactor);
}

/**
 * EYELASHES — quadratic-bezier lashes growing from the densified upper lid.
 * Direction: from iris centre through each lid point (naturally outward).
 * Length peaks in the middle (sin envelope). Curl fans away from lid centre
 * so inner lashes tilt inward and outer lashes tilt outward, mimicking
 * the natural spread of a real lash line.
 */
function drawEyelashes(ctx, L, W, H, opacity, yawStart, yawFull) {
    if (opacity < 0.01) return;

    const { rFactor, lFactor } = getYawFactors(L, yawStart, yawFull);
    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));
    const spacing = faceW * 0.010; // target gap between adjacent lashes

    const lashes = (topIdx, irisIdx, fadeFactor) => {
        const iris = lp(L, irisIdx, W, H);
        const raw = topIdx.map(i => lp(L, i, W, H));
        const pts = densify(raw, spacing);
        const total = pts.length;
        const midX = pts.reduce((s, p) => s + p[0], 0) / total;

        ctx.save();
        if (fadeFactor >= 1) { ctx.restore(); return; }
        ctx.globalAlpha = 1 - fadeFactor;

        pts.forEach((pt, i) => {
            // Unit vector from iris centre to lid point (outward)
            let dx = pt[0] - iris[0], dy = pt[1] - iris[1];
            const d = Math.hypot(dx, dy) || 1;
            dx /= d; dy /= d;

            // Sine envelope: lashes longest in middle of lid
            const t = i / Math.max(1, total - 1);
            const len = faceW * 0.036 * (0.42 + 0.88 * Math.sin(Math.PI * t)) * opacity;

            // Curl: perpendicular component fans away from lid midpoint
            // curlSign > 0 → curl toward larger x, < 0 → curl toward smaller x
            const curlSign = pt[0] >= midX ? 1 : -1;
            const cf = 0.26;
            const cpx = pt[0] + dx * len * 0.5 + curlSign * (-dy) * len * cf;
            const cpy = pt[1] + dy * len * 0.5 + curlSign * (dx) * len * cf;
            const ex = pt[0] + dx * len;
            const ey = pt[1] + dy * len;

            // Opacity pulses with sine envelope (thicker, darker middle lashes)
            const a = 0.60 + 0.40 * Math.sin(Math.PI * t);

            ctx.save();
            ctx.beginPath();
            ctx.moveTo(pt[0], pt[1]);
            ctx.quadraticCurveTo(cpx, cpy, ex, ey);
            ctx.strokeStyle = `rgba(8, 3, 5, ${a})`;
            ctx.lineWidth = Math.max(0.4, faceW * 0.0035 * (0.5 + 0.7 * opacity));
            ctx.lineCap = "round";
            ctx.stroke();
            ctx.restore();
        });

        ctx.restore();
    };

    lashes(R_EYE_TOP, R_IRIS, rFactor);
    lashes(L_EYE_TOP, L_IRIS, lFactor);
}

// ─── Parameter config ──────────────────────────────────────────────────────
const YAW_PARAMS = [
    { key: "yawStart", label: "Fade starts", swatch: "#6366f1", default: 0.040, min: 0, max: 0.06, step: 0.001 },
    { key: "yawFull", label: "Fully hidden", swatch: "#a855f7", default: 0.120, min: 0, max: 0.12, step: 0.001 },
];

const PARAMS = [
    { key: "foundation", label: "Foundation", swatch: "#d4b08c", default: 1.00, min: 0, max: 1, step: 0.01 },
    { key: "blush", label: "Blush", swatch: "#d44844", default: 1.00, min: 0, max: 1, step: 0.01 },
    { key: "lipstick", label: "Lipstick", swatch: "#911620", default: 0.15, min: 0, max: 1, step: 0.01 },
    { key: "eyeliner", label: "Eyeliner", swatch: "#120608", default: 0.80, min: 0, max: 1, step: 0.01 },
    { key: "lashes", label: "Lashes", swatch: "#0a0305", default: 0.76, min: 0, max: 1, step: 0.01 },
];

const ALL_PARAMS = [...YAW_PARAMS, ...PARAMS];

// ─── Component ─────────────────────────────────────────────────────────────
export default function MakeupFilter() {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const lipCanvasRef = useRef(null); // offscreen – lipstick masking
    const faceMeshRef = useRef(null);
const animRef = useRef(null);
    const paramsRef = useRef(Object.fromEntries(ALL_PARAMS.map(p => [p.key, p.default])));

    const [params, setParams] = useState(paramsRef.current);
    const [ready, setReady] = useState(false);
    const [error, setError] = useState(null);

    useEffect(() => {
        let active = true;

        const start = async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" },
                });
                const video = videoRef.current;
                video.srcObject = stream;
                await video.play();

                const W = video.videoWidth || 1280;
                const H = video.videoHeight || 720;

                canvasRef.current.width = W;
                canvasRef.current.height = H;

                // Offscreen canvas for lipstick layer compositing
                const lipCanvas = document.createElement("canvas");
                lipCanvas.width = W; lipCanvas.height = H;
                lipCanvasRef.current = lipCanvas;

                // Load MediaPipe FaceMesh
                const mp = await import("@mediapipe/face_mesh");
                const faceMesh = new mp.FaceMesh({
                    locateFile: f =>
                        `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
                });
                faceMesh.setOptions({
                    maxNumFaces: 1,
                    refineLandmarks: true, // required for iris landmarks 468/473
                    minDetectionConfidence: 0.7,
                    minTrackingConfidence: 0.7,
                });
                let lmCurr = null, lmVelocity = null, lmTimestamp = 0;
                let sending = false;

                faceMesh.onResults(res => {
                    if (!active) return;
                    const lm = res.multiFaceLandmarks?.[0] ?? null;
                    if (!lm) { lmCurr = null; lmVelocity = null; sending = false; return; }

                    const now = performance.now();
                    if (lmCurr) {
                        const dt = (now - lmTimestamp) / 1000;
                        if (dt > 0) {
                            lmVelocity = lm.map((p, i) => ({
                                x: (p.x - lmCurr[i].x) / dt,
                                y: (p.y - lmCurr[i].y) / dt,
                                z: (p.z - lmCurr[i].z) / dt,
                            }));
                        }
                    }
                    lmCurr = lm;
                    lmTimestamp = now;
                    sending = false;
                });
                faceMeshRef.current = faceMesh;

                setReady(true);

                const detectLoop = () => {
                    if (!active) return;
                    if (!sending && video.readyState >= 2) {
                        sending = true;
                        faceMesh.send({ image: video });
                    }
                    requestAnimationFrame(detectLoop);
                };

                const renderLoop = () => {
                    if (!active) return;
                    const ctx = canvasRef.current?.getContext("2d");
                    if (ctx && video.readyState >= 2) {
                        ctx.drawImage(video, 0, 0, W, H);
                        if (lmCurr) {
                            let L = lmCurr;
                            if (lmVelocity) {
                                const age = Math.min((performance.now() - lmTimestamp) / 1000, 0.1);
                                L = lmCurr.map((p, i) => ({
                                    x: p.x + lmVelocity[i].x * age,
                                    y: p.y + lmVelocity[i].y * age,
                                    z: p.z + lmVelocity[i].z * age,
                                }));
                            }
                            const p = paramsRef.current;
                            drawFoundation(ctx, L, W, H, p.foundation);
                            drawBlush(ctx, L, W, H, p.blush);
                            drawLipstick(ctx, lipCanvasRef.current, L, W, H, p.lipstick);
                            drawEyeliner(ctx, L, W, H, p.eyeliner, p.yawStart, p.yawFull);
                            drawEyelashes(ctx, L, W, H, p.lashes, p.yawStart, p.yawFull);
                        }
                    }
                    animRef.current = requestAnimationFrame(renderLoop);
                };

                detectLoop();
                renderLoop();
            } catch (e) {
                if (active)
                    setError("Camera access denied — please allow camera permissions and reload.");
            }
        };

        start();
        return () => {
            active = false;
            cancelAnimationFrame(animRef.current);
            faceMeshRef.current?.close();
            videoRef.current?.srcObject?.getTracks().forEach(t => t.stop());
        };
    }, []);

    const updateParam = (key, val) => {
        const next = { ...paramsRef.current, [key]: val };
        paramsRef.current = next;
        setParams({ ...next });
    };

    const resetAll = () => {
        const d = Object.fromEntries(ALL_PARAMS.map(p => [p.key, p.default]));
        paramsRef.current = d;
        setParams({ ...d });
    };

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-zinc-950 gap-6 py-10">

            {/* ── Camera view ──────────────────────────────────────── */}
            <div className="relative">
                {/* Loading placeholder */}
                {!ready && !error && (
                    <div
                        className="w-[800px] h-[450px] rounded-3xl bg-zinc-900 border border-white/5
                       flex items-center justify-center"
                    >
                        <div className="flex flex-col items-center gap-3 text-white/35">
                            <div className="w-7 h-7 rounded-full border-2 border-white/15 border-t-white/50 animate-spin" />
                            <span className="text-xs tracking-[0.2em] uppercase">Loading face mesh</span>
                        </div>
                    </div>
                )}

                {error && (
                    <div
                        className="w-[800px] h-[450px] rounded-3xl bg-zinc-900 border border-red-500/15
                       flex items-center justify-center"
                    >
                        <p className="text-red-400/80 text-sm px-10 text-center leading-relaxed">{error}</p>
                    </div>
                )}

                <video ref={videoRef} playsInline muted className="hidden" />

                {/* Main canvas – CSS mirror so the feed feels like a selfie */}
                <canvas
                    ref={canvasRef}
                    className={`
            scale-x-[-1] block rounded-3xl
            border border-white/[0.07]
            transition-opacity duration-500
            ${ready ? "opacity-100" : "opacity-0 absolute pointer-events-none"}
          `}
                    style={{
                        width: "800px",
                        height: "450px",
                        boxShadow: "0 0 0 1px rgba(255,255,255,0.04), 0 32px 80px rgba(0,0,0,0.7)",
                    }}
                />
            </div>

            {/* ── Controls panel ───────────────────────────────────── */}
            {ready && (
                <div
                    className="bg-white/[0.04] border border-white/[0.07] rounded-2xl
                     p-6 backdrop-blur-sm"
                    style={{ width: "800px" }}
                >
                    {/* Header */}
                    <div className="flex items-end justify-between mb-6">
                        <div>
                            <h2 className="text-white/90 text-base font-medium tracking-wide">Makeup</h2>
                            <p className="text-white/28 text-xs mt-0.5 tracking-wide">Drag each slider to adjust intensity</p>
                        </div>
                        <button
                            onClick={resetAll}
                            className="text-white/28 hover:text-white/55 text-[11px] tracking-[0.15em]
                         uppercase border border-white/10 hover:border-white/20
                         px-3 py-1.5 rounded-full transition-all duration-200"
                        >
                            Reset
                        </button>
                    </div>

                    {/* ── Head-turn fade sliders ── */}
                    <div className="mb-5">
                        <p className="text-white/30 text-[10px] uppercase tracking-[0.18em] mb-3">Head-turn fade</p>
                        <div className="grid grid-cols-2 gap-5">
                            {YAW_PARAMS.map(({ key, label, swatch, min, max, step }) => {
                                const val = params[key];
                                const pct = ((val - min) / (max - min)) * 100;
                                return (
                                    <div key={key} className="flex flex-col gap-2.5">
                                        <div className="flex items-center justify-between">
                                            <div className="flex items-center gap-1.5">
                                                <span
                                                    className="w-2 h-2 rounded-full flex-shrink-0 ring-1 ring-white/10"
                                                    style={{ backgroundColor: swatch }}
                                                />
                                                <span className="text-white/55 text-[11px] tracking-wide">{label}</span>
                                            </div>
                                            <span className="text-white/25 text-[10px] tabular-nums">{val.toFixed(3)}</span>
                                        </div>
                                        <div className="relative h-1.5 bg-white/[0.08] rounded-full">
                                            <div
                                                className="absolute left-0 top-0 h-full rounded-full pointer-events-none"
                                                style={{
                                                    width: `${pct}%`,
                                                    background: `linear-gradient(to right, ${swatch}99, ${swatch})`,
                                                }}
                                            />
                                            <input
                                                type="range"
                                                min={min} max={max} step={step}
                                                value={val}
                                                onChange={e => updateParam(key, parseFloat(e.target.value))}
                                                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                            />
                                            <div
                                                className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full
                                     bg-white shadow-lg pointer-events-none ring-1 ring-white/20"
                                                style={{ left: `calc(${pct}% - 7px)` }}
                                            />
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>

                    <div className="border-t border-white/[0.06] pt-5 mb-5">
                        <p className="text-white/30 text-[10px] uppercase tracking-[0.18em] mb-3">Makeup</p>
                    </div>

                    {/* ── Makeup sliders ── */}
                    <div className="grid grid-cols-5 gap-5">
                        {PARAMS.map(({ key, label, swatch, min, max, step }) => {
                            const val = params[key];
                            const pct = ((val - min) / (max - min)) * 100;
                            return (
                                <div key={key} className="flex flex-col gap-2.5">
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5">
                                            <span
                                                className="w-2 h-2 rounded-full flex-shrink-0 ring-1 ring-white/10"
                                                style={{ backgroundColor: swatch }}
                                            />
                                            <span className="text-white/55 text-[11px] tracking-wide">{label}</span>
                                        </div>
                                        <span className="text-white/25 text-[10px] tabular-nums">{Math.round(pct)}%</span>
                                    </div>
                                    <div className="relative h-1.5 bg-white/[0.08] rounded-full">
                                        <div
                                            className="absolute left-0 top-0 h-full rounded-full pointer-events-none"
                                            style={{
                                                width: `${pct}%`,
                                                background: `linear-gradient(to right, ${swatch}99, ${swatch})`,
                                            }}
                                        />
                                        <input
                                            type="range"
                                            min={min} max={max} step={step}
                                            value={val}
                                            onChange={e => updateParam(key, parseFloat(e.target.value))}
                                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        />
                                        <div
                                            className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full
                                 bg-white shadow-lg pointer-events-none ring-1 ring-white/20"
                                            style={{ left: `calc(${pct}% - 7px)` }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    {/* Technique footnotes */}
                    <div className="mt-6 pt-5 border-t border-white/[0.06] grid grid-cols-5 gap-4">
                        {[
                            { label: "Foundation", note: "Soft blobs at face zones, no hard clip" },
                            { label: "Blush", note: "Elliptical gradient, cheek apples" },
                            { label: "Lipstick", note: "Outer path minus mouth opening" },
                            { label: "Eyeliner", note: "3-pass blur: smudge + body + sharp edge" },
                            { label: "Lashes", note: "Bézier curves, sin-envelope length" },
                        ].map(({ label, note }) => (
                            <div key={label}>
                                <p className="text-white/40 text-[10px] font-medium">{label}</p>
                                <p className="text-white/18 text-[9px] mt-0.5 leading-relaxed">{note}</p>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}