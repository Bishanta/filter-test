"use client";
import { useEffect, useRef, useState } from "react";

const CANVAS_W = 600;
const CANVAS_H = 700;

// Points to collect, in order
const POINT_DEFS = [
    { key: "leftEye",  label: "Left Eye Hole",  color: "#60a5fa", hint: "Click the centre of the LEFT eye opening" },
    { key: "rightEye", label: "Right Eye Hole", color: "#34d399", hint: "Click the centre of the RIGHT eye opening" },
    { key: "nose",     label: "Nose Tip",        color: "#f472b6", hint: "Click the tip of the nose bump" },
    { key: "lips",     label: "Lips Centre",     color: "#fb923c", hint: "Click the centre of the lips/mouth area" },
];

// Convert canvas pixel → model local space (inverse of the render transform)
function canvasToModel(cx, cy, renderScale) {
    const worldX =  (cx - CANVAS_W / 2);           // pixel offset from canvas centre
    const worldY = -(cy - CANVAS_H / 2);           // Y flipped
    return { x: worldX / renderScale, y: worldY / renderScale };
}

// Derive the constants MaskFilter needs from the 4 picked points
function deriveConstants(pts) {
    const { leftEye, rightEye, nose, lips } = pts;
    const MODEL_IRIS_DIST = Math.abs(rightEye.mx - leftEye.mx);
    const MODEL_EYE_Y     = (leftEye.my + rightEye.my) / 2;
    const MODEL_NOSE_Y    = nose.my;
    const MODEL_LIPS_Y    = lips.my;
    return { MODEL_IRIS_DIST, MODEL_EYE_Y, MODEL_NOSE_Y, MODEL_LIPS_Y };
}

export default function MaskCalibrator() {
    const canvasRef      = useRef(null);
    const rendererRef    = useRef(null);
    const renderScaleRef = useRef(1);

    const [step,   setStep]   = useState(0);       // which point we're collecting next
    const [points, setPoints] = useState({});       // { leftEye: {x,y,mx,my}, … }
    const [done,   setDone]   = useState(false);
    const [status, setStatus] = useState("Loading mask…");

    // ── Load mask + render statically ──────────────────────────────────────────
    useEffect(() => {
        let disposed = false;

        (async () => {
            const THREE  = await import("three");
            const { GLTFLoader }     = await import("three/addons/loaders/GLTFLoader.js");
            const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
            await MeshoptDecoder.ready;

            if (disposed) return;
            const canvas = canvasRef.current;

            const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
            renderer.setPixelRatio(1);   // keep 1:1 for exact pixel math
            renderer.setSize(CANVAS_W, CANVAS_H, false);
            renderer.outputColorSpace = THREE.SRGBColorSpace;
            renderer.setClearColor(0x111111, 1);
            rendererRef.current = renderer;

            // Orthographic camera — 1 world unit = 1 pixel
            const camera = new THREE.OrthographicCamera(
                -CANVAS_W / 2,  CANVAS_W / 2,
                 CANVAS_H / 2, -CANVAS_H / 2,
                -1000, 1000
            );
            camera.position.set(0, 0, 100);
            camera.lookAt(0, 0, 0);

            const scene = new THREE.Scene();
            scene.add(new THREE.AmbientLight(0xffffff, 2.0));
            const front = new THREE.DirectionalLight(0xffffff, 3.0);
            front.position.set(0, 0.3, 1); scene.add(front);

            // Subtle grid so empty canvas is obvious
            const gridHelper = new THREE.GridHelper(600, 20, 0x333333, 0x222222);
            gridHelper.rotation.x = Math.PI / 2;
            scene.add(gridHelper);

            const loader = new GLTFLoader();
            loader.setMeshoptDecoder(MeshoptDecoder);
            const gltf  = await loader.loadAsync("/assets/mask.glb");
            const model = gltf.scene;

            // Centre model on bbox origin (same as MaskFilter does)
            const bbox   = new THREE.Box3().setFromObject(model);
            const center = bbox.getCenter(new THREE.Vector3());
            const size   = bbox.getSize(new THREE.Vector3());
            model.position.sub(center);

            // Scale to fill ~85% of canvas height — store scale for inverse mapping
            const renderScale = (CANVAS_H * 0.85) / size.y;
            renderScaleRef.current = renderScale;

            const pivot = new THREE.Group();
            pivot.add(model);
            pivot.scale.setScalar(renderScale);
            scene.add(pivot);

            if (disposed) return;
            renderer.render(scene, camera);
            setStatus("Click on the mask to mark each feature →");
        })();

        return () => { disposed = true; rendererRef.current?.dispose(); };
    }, []);

    // ── Handle canvas click ────────────────────────────────────────────────────
    const handleClick = (e) => {
        if (done) return;
        const rect = canvasRef.current.getBoundingClientRect();

        // Account for CSS scaling (canvas may be displayed smaller than its pixel size)
        const scaleX = CANVAS_W / rect.width;
        const scaleY = CANVAS_H / rect.height;
        const cx = (e.clientX - rect.left) * scaleX;
        const cy = (e.clientY - rect.top)  * scaleY;

        const { x: mx, y: my } = canvasToModel(cx, cy, renderScaleRef.current);

        const key = POINT_DEFS[step].key;
        const next = { ...points, [key]: { cx, cy, mx, my } };
        setPoints(next);

        if (step + 1 >= POINT_DEFS.length) {
            setDone(true);
            setStatus("All points collected! Copy the constants below.");
        } else {
            setStep(step + 1);
        }
    };

    const reset = () => { setStep(0); setPoints({}); setDone(false); setStatus("Click on the mask to mark each feature →"); };

    const constants = done ? deriveConstants(points) : null;

    const currentDef  = POINT_DEFS[step];
    const crosshairSize = 14;

    return (
        <div className="flex flex-col items-center gap-6 min-h-screen bg-zinc-950 py-10">
            <h1 className="text-white/70 text-sm font-semibold tracking-[0.25em] uppercase">
                Mask Calibrator
            </h1>
            <p className="text-white/40 text-xs max-w-lg text-center">
                Click directly on the mask to mark each feature in order.
                The tool converts your clicks to model-space coordinates and outputs
                the constants for MaskFilter.jsx.
            </p>

            {/* Step indicators */}
            <div className="flex gap-3">
                {POINT_DEFS.map((pd, i) => {
                    const collected = points[pd.key];
                    const active    = !done && i === step;
                    return (
                        <div key={pd.key}
                            className={`px-3 py-1.5 rounded-full text-[11px] font-medium border transition-all ${
                                collected
                                    ? "border-white/20 text-white/60 bg-white/5"
                                    : active
                                        ? "border-white/50 text-white bg-white/10 animate-pulse"
                                        : "border-white/10 text-white/25"
                            }`}
                            style={active || collected ? { borderColor: pd.color + "88", color: collected ? pd.color : "#fff" } : {}}
                        >
                            {collected ? "✓ " : active ? "→ " : ""}{pd.label}
                        </div>
                    );
                })}
            </div>

            {/* Canvas + click overlays */}
            <div
                className="relative rounded-2xl overflow-hidden border border-white/10 cursor-crosshair shadow-2xl"
                style={{ width: CANVAS_W, height: CANVAS_H }}
                onClick={handleClick}
            >
                <canvas
                    ref={canvasRef}
                    width={CANVAS_W}
                    height={CANVAS_H}
                    className="block w-full h-full"
                />

                {/* Hint overlay */}
                {!done && (
                    <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-4 py-2 bg-black/70 rounded-full backdrop-blur-sm pointer-events-none">
                        <span className="text-xs font-medium" style={{ color: currentDef.color }}>
                            {currentDef.hint}
                        </span>
                    </div>
                )}

                {/* Crosshair markers */}
                {POINT_DEFS.map((pd) => {
                    const pt = points[pd.key];
                    if (!pt) return null;
                    // Scale from canvas pixels to displayed CSS pixels
                    const dispX = pt.cx * (1);   // canvas is rendered 1:1 here
                    const dispY = pt.cy * (1);
                    return (
                        <div key={pd.key} className="absolute pointer-events-none" style={{ left: pt.cx, top: pt.cy }}>
                            {/* Crosshair */}
                            <div style={{
                                position: "absolute",
                                width:  crosshairSize * 2,
                                height: 2,
                                background: pd.color,
                                left: -crosshairSize,
                                top: -1,
                                boxShadow: `0 0 4px ${pd.color}`,
                            }} />
                            <div style={{
                                position: "absolute",
                                width:  2,
                                height: crosshairSize * 2,
                                background: pd.color,
                                left: -1,
                                top: -crosshairSize,
                                boxShadow: `0 0 4px ${pd.color}`,
                            }} />
                            {/* Label */}
                            <div className="absolute text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap"
                                style={{ background: pd.color + "33", color: pd.color, left: 10, top: -18, border: `1px solid ${pd.color}66` }}>
                                {pd.label}
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Status */}
            <p className="text-white/40 text-xs">{status}</p>

            {/* Results */}
            {done && constants && (
                <div className="bg-zinc-900 border border-white/10 rounded-2xl p-6 w-[600px]">
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-white/80 text-sm font-semibold">Constants for MaskFilter.jsx</h2>
                        <button onClick={reset} className="text-white/30 hover:text-white/60 text-[11px] tracking-widest uppercase border border-white/10 px-3 py-1 rounded-full transition-all">
                            Re-mark
                        </button>
                    </div>

                    <pre className="bg-black/50 rounded-xl p-4 text-xs font-mono leading-relaxed overflow-x-auto text-green-300 select-all">
{`// Paste these into MaskFilter.jsx replacing the existing constants:
const MODEL_IRIS_DIST = ${constants.MODEL_IRIS_DIST.toFixed(4)};  // left-eye X to right-eye X
const MODEL_EYE_Y     = ${constants.MODEL_EYE_Y.toFixed(4)};      // eye-hole Y above bbox origin
const MODEL_NOSE_Y    = ${constants.MODEL_NOSE_Y.toFixed(4)};     // nose tip Y (for reference)
const MODEL_LIPS_Y    = ${constants.MODEL_LIPS_Y.toFixed(4)};     // lips centre Y (for reference)`}
                    </pre>

                    <div className="mt-4 grid grid-cols-4 gap-3">
                        {POINT_DEFS.map((pd) => {
                            const pt = points[pd.key];
                            return (
                                <div key={pd.key} className="bg-black/30 rounded-lg p-3 border" style={{ borderColor: pd.color + "44" }}>
                                    <p className="text-[10px] font-medium mb-1" style={{ color: pd.color }}>{pd.label}</p>
                                    <p className="text-white/50 text-[10px] font-mono">X {pt.mx.toFixed(4)}</p>
                                    <p className="text-white/50 text-[10px] font-mono">Y {pt.my.toFixed(4)}</p>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </div>
    );
}
