"use client";
import { useEffect, useRef, useState } from "react";

// ─── Landmark index groups ─────────────────────────────────────────────────
const FACE_OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
    397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
    172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109,
];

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
// Mirrors the SunglassFilter yaw formula: raw MediaPipe z is negated to get
// Three.js depth, so yaw = (L[127].z - L[356].z) * W.  We work in normalised
// z units directly and scale the thresholds accordingly.
const YAW_START = 0.004;   // ~5 px at 1280 w – just past dead-centre
const YAW_FULL  = 0.016;   // ~20 px – eye fully occluded by head profile

/**
 * Returns {rFactor, lFactor} ∈ [0,1].
 * rFactor → how much R_EYE_TOP (display-LEFT eye) should be clipped.
 * lFactor → how much L_EYE_TOP (display-RIGHT eye) should be clipped.
 * Positive yaw = head turning to display-left (landmark 356 goes further back).
 */
function getYawFactors(L) {
    const yaw = L[127].z - L[356].z;
    const rFactor = Math.max(0, Math.min(1, ( yaw - YAW_START) / (YAW_FULL - YAW_START)));
    const lFactor = Math.max(0, Math.min(1, (-yaw - YAW_START) / (YAW_FULL - YAW_START)));
    return { rFactor, lFactor };
}

/**
 * Apply a canvas clip that progressively removes an eye element from its
 * outer corner inward as `factor` goes 0 → 1.
 * clipSide 'right' → outer corner is at maxX (R_EYE in image space).
 * clipSide 'left'  → outer corner is at minX (L_EYE in image space).
 * Returns false when the element is fully hidden (caller should skip drawing).
 * Must be called inside ctx.save() / ctx.restore().
 */
function applyEyeClip(ctx, pts, W, H, factor, clipSide) {
    if (factor >= 1) return false;
    if (factor <= 0) return true;

    const xs  = pts.map(p => p[0]);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const pad  = (maxX - minX) * 0.15;

    ctx.beginPath();
    if (clipSide === 'right') {
        // Sweep clip boundary from just beyond the outer (right) edge toward the inner edge
        const clipX = (maxX + pad) + ((minX - pad) - (maxX + pad)) * factor;
        ctx.rect(0, 0, clipX, H);
    } else {
        // Sweep clip boundary from just beyond the outer (left) edge toward the inner edge
        const clipX = (minX - pad) + ((maxX + pad) - (minX - pad)) * factor;
        ctx.rect(clipX, 0, W - clipX, H);
    }
    ctx.clip();
    return true;
}

// ─── Drawing layers ────────────────────────────────────────────────────────

/**
 * FOUNDATION — warm skin-tone radial gradient clipped to the face oval.
 * Evens out skin tone at low opacity so it reads as "airbrushed".
 */
function drawFoundation(ctx, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const pts = FACE_OVAL.map(i => lp(L, i, W, H));
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const r = Math.max(...pts.map(p => dist(p, [cx, cy]))) * 1.05;

    const grd = ctx.createRadialGradient(cx, cy * 0.88, 0, cx, cy, r);
    grd.addColorStop(0, `rgba(218, 178, 148, ${opacity * 0.14})`);
    grd.addColorStop(0.55, `rgba(208, 168, 138, ${opacity * 0.11})`);
    grd.addColorStop(1, `rgba(198, 158, 128, 0)`);

    ctx.save();
    tracePath(ctx, pts, true);
    ctx.fillStyle = grd;
    ctx.fill();
    ctx.restore();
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
 * EYELINER — dark smooth stroke tracing the upper lid arc on both eyes,
 * finishing with a short flicked wing that extends the last segment
 * outward and slightly upward.
 */
function drawEyeliner(ctx, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));
    const lw = Math.max(1, faceW * 0.0062) * (0.5 + opacity * 1.0);

    const liner = (topIdx) => {
        const pts = topIdx.map(i => lp(L, i, W, H));

        ctx.save();
        ctx.strokeStyle = `rgba(16, 6, 8, ${0.72 + opacity * 0.28})`;
        ctx.lineWidth = lw;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        tracePath(ctx, pts);
        ctx.stroke();

        // Wing: extrapolate last segment, lift tip upward
        const last = pts[pts.length - 1];
        const prev = pts[pts.length - 2];
        let dx = last[0] - prev[0], dy = last[1] - prev[1];
        const d = Math.hypot(dx, dy) || 1;
        dx /= d; dy /= d;
        const wl = faceW * 0.020 * opacity;
        const wx = last[0] + dx * wl;
        const wy = last[1] + dy * wl - wl * 0.50; // lift

        ctx.beginPath();
        ctx.moveTo(last[0], last[1]);
        ctx.lineTo(wx, wy);
        ctx.lineWidth = lw * 0.75; // slightly thinner tip
        ctx.stroke();
        ctx.restore();
    };

    liner(R_EYE_TOP);
    liner(L_EYE_TOP);
}

/**
 * EYELASHES — quadratic-bezier lashes growing from the densified upper lid.
 * Direction: from iris centre through each lid point (naturally outward).
 * Length peaks in the middle (sin envelope). Curl fans away from lid centre
 * so inner lashes tilt inward and outer lashes tilt outward, mimicking
 * the natural spread of a real lash line.
 */
function drawEyelashes(ctx, L, W, H, opacity) {
    if (opacity < 0.01) return;

    const faceW = dist(lp(L, 234, W, H), lp(L, 454, W, H));
    const spacing = faceW * 0.010; // target gap between adjacent lashes

    const lashes = (topIdx, irisIdx) => {
        const iris = lp(L, irisIdx, W, H);
        const raw = topIdx.map(i => lp(L, i, W, H));
        const pts = densify(raw, spacing);
        const total = pts.length;
        const midX = pts.reduce((s, p) => s + p[0], 0) / total;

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
    };

    lashes(R_EYE_TOP, R_IRIS);
    lashes(L_EYE_TOP, L_IRIS);
}

// ─── Parameter config ──────────────────────────────────────────────────────
const PARAMS = [
    { key: "foundation", label: "Foundation", swatch: "#d4b08c", default: 0.52 },
    { key: "blush", label: "Blush", swatch: "#d44844", default: 0.62 },
    { key: "lipstick", label: "Lipstick", swatch: "#911620", default: 0.74 },
    { key: "eyeliner", label: "Eyeliner", swatch: "#120608", default: 0.80 },
    { key: "lashes", label: "Lashes", swatch: "#0a0305", default: 0.76 },
];

// ─── Component ─────────────────────────────────────────────────────────────
export default function MakeupFilter() {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const lipCanvasRef = useRef(null); // offscreen – lipstick masking
    const faceMeshRef = useRef(null);
    const landmarksRef = useRef(null); // latest landmarks from MediaPipe
    const animRef = useRef(null);
    const paramsRef = useRef(Object.fromEntries(PARAMS.map(p => [p.key, p.default])));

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
                faceMesh.onResults(res => {
                    // Store latest landmarks – render loop reads them every rAF
                    landmarksRef.current = res.multiFaceLandmarks?.[0] ?? null;
                });
                faceMeshRef.current = faceMesh;

                setReady(true);

                // ── Render loop ──────────────────────────────────────────────────
                const loop = async () => {
                    if (!active) return;
                    const ctx = canvasRef.current?.getContext("2d");
                    if (!ctx || video.readyState < 2) {
                        animRef.current = requestAnimationFrame(loop);
                        return;
                    }

                    // 1. Blit raw video frame
                    ctx.drawImage(video, 0, 0, W, H);

                    // 2. Apply makeup layers (if face detected)
                    const L = landmarksRef.current;
                    if (L) {
                        const p = paramsRef.current;
                        drawFoundation(ctx, L, W, H, p.foundation);
                        drawBlush(ctx, L, W, H, p.blush);
                        drawLipstick(ctx, lipCanvasRef.current, L, W, H, p.lipstick);
                        drawEyeliner(ctx, L, W, H, p.eyeliner);
                        drawEyelashes(ctx, L, W, H, p.lashes);
                    }

                    // 3. Feed raw video (not canvas) to MediaPipe for next frame landmarks
                    await faceMesh.send({ image: video });
                    animRef.current = requestAnimationFrame(loop);
                };
                loop();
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
        const d = Object.fromEntries(PARAMS.map(p => [p.key, p.default]));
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

                    {/* Sliders */}
                    <div className="grid grid-cols-5 gap-5">
                        {PARAMS.map(({ key, label, swatch }) => {
                            const val = params[key];
                            const pct = val * 100;
                            return (
                                <div key={key} className="flex flex-col gap-2.5">
                                    {/* Label row */}
                                    <div className="flex items-center justify-between">
                                        <div className="flex items-center gap-1.5">
                                            {/* Colour swatch */}
                                            <span
                                                className="w-2 h-2 rounded-full flex-shrink-0 ring-1 ring-white/10"
                                                style={{ backgroundColor: swatch }}
                                            />
                                            <span className="text-white/55 text-[11px] tracking-wide">{label}</span>
                                        </div>
                                        <span className="text-white/25 text-[10px] tabular-nums">{Math.round(pct)}%</span>
                                    </div>

                                    {/* Track */}
                                    <div className="relative h-1.5 bg-white/[0.08] rounded-full">
                                        {/* Filled section */}
                                        <div
                                            className="absolute left-0 top-0 h-full rounded-full pointer-events-none"
                                            style={{
                                                width: `${pct}%`,
                                                background: `linear-gradient(to right, ${swatch}99, ${swatch})`,
                                            }}
                                        />
                                        {/* Native range input (invisible, full overlay for interaction) */}
                                        <input
                                            type="range"
                                            min="0" max="1" step="0.01"
                                            value={val}
                                            onChange={e => updateParam(key, parseFloat(e.target.value))}
                                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        />
                                        {/* Custom thumb */}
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
                            { label: "Foundation", note: "Radial gradient over face oval" },
                            { label: "Blush", note: "Elliptical gradient, cheek apples" },
                            { label: "Lipstick", note: "Outer path minus mouth opening" },
                            { label: "Eyeliner", note: "Upper lid stroke + flicked wing" },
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