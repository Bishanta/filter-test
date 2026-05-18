"use client";
import { useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// MediaPipe landmark indices
// ---------------------------------------------------------------------------
const LM = {
    NOSE_TIP: 4,
    NOSE_BRIDGE: 168,
    LEFT_CHEEK: 234,   // outer-left cheek
    RIGHT_CHEEK: 454,   // outer-right cheek
    CHIN: 152,
    FOREHEAD: 10,
    UPPER_LIP: 13,
    LEFT_EAR: 127,   // temple — yaw reference
    RIGHT_EAR: 356,
    R_IRIS: 468,   // right iris centre (refineLandmarks required)
    L_IRIS: 473,   // left  iris centre
};

// ---------------------------------------------------------------------------
// Model-space measurements (from MaskCalibrator user clicks)
//
//   MODEL_EYE_Y    — Y of the mask's upper edge (nose-bridge curve) in model
//                    local space (bbox-centred). Negative = below bbox centre.
//   MODEL_REF_WIDTH — bbox X width, maps cheek-to-cheek face width → scale.
// ---------------------------------------------------------------------------
const MODEL_EYE_Y = -0.1089;  // upper edge of mask in model space
const MODEL_REF_WIDTH = 0.9796;  // bbox X width

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function lmToWorld(lm, W, H, THREE) {
    return new THREE.Vector3(
        (lm.x - 0.5) * W,
        -(lm.y - 0.5) * H,
        -lm.z * W,
    );
}

function buildFaceBasis(L, W, H, THREE) {
    const get = (i) => lmToWorld(L[i], W, H, THREE);

    const leftCheek = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const chin = get(LM.CHIN);
    const forehead = get(LM.FOREHEAD);

    const xAxis = new THREE.Vector3().subVectors(rightCheek, leftCheek).normalize();
    const yRaw = new THREE.Vector3().subVectors(forehead, chin).normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yRaw).normalize();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();

    const rotMatrix = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(rotMatrix);

    return { xAxis, yAxis, zAxis, quaternion };
}

// ---------------------------------------------------------------------------
// Scene init
// ---------------------------------------------------------------------------
async function initScene(canvas, glbUrl) {
    const W = canvas.width, H = canvas.height;

    const THREE = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
    await MeshoptDecoder.ready;

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.localClippingEnabled = false;   // required for edge clipping

    const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -500, 500);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);

    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.8));
    const front = new THREE.DirectionalLight(0xffffff, 3.5); front.position.set(0, 0.4, 1); scene.add(front);
    const rim = new THREE.DirectionalLight(0xaaccff, 1.2); rim.position.set(-1, 1, 0.5); scene.add(rim);
    const fill = new THREE.DirectionalLight(0xffffff, 0.6); fill.position.set(0, -1, 0.5); scene.add(fill);

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf = await loader.loadAsync(glbUrl);
    const model = gltf.scene;

    // Centre the model on its bbox so the pivot origin = bbox centre
    const bbox = new THREE.Box3().setFromObject(model);
    const center = bbox.getCenter(new THREE.Vector3());
    const size = bbox.getSize(new THREE.Vector3());
    model.position.sub(center);
    model.userData.refWidth = size.x;

    const pivot = new THREE.Group();
    pivot.add(model);
    scene.add(pivot);

    return { THREE, renderer, scene, camera, pivot, W, H };
}

// ---------------------------------------------------------------------------
// Per-frame update
// ---------------------------------------------------------------------------
function updateFrame(state, landmarks, adjust) {
    const { THREE, renderer, scene, camera, pivot, W, H } = state;

    const get = (i) => lmToWorld(landmarks[i], W, H, THREE);

    // ── Face basis ────────────────────────────────────────────────────────────
    const { xAxis, yAxis, zAxis, quaternion } = buildFaceBasis(landmarks, W, H, THREE);

    // ── Key landmarks ─────────────────────────────────────────────────────────
    const noseBridge = get(LM.NOSE_BRIDGE); // 168 — maps to mask's upper edge
    const noseTip = get(LM.NOSE_TIP);
    const chin = get(LM.CHIN);
    const leftCheek = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const leftEar = get(LM.LEFT_EAR);
    const rightEar = get(LM.RIGHT_EAR);

    // ── Face measurements ─────────────────────────────────────────────────────
    const faceWidth = leftCheek.distanceTo(rightCheek);
    const noseToChin = noseTip.distanceTo(chin);

    // ── Scale: cheek-to-cheek drives mask width ───────────────────────────────
    const scale = (faceWidth / MODEL_REF_WIDTH) * adjust.scale;

    // ── Anchor: nose bridge maps to MODEL_EYE_Y level (mask's upper edge) ─────
    // MODEL_EYE_Y is negative (below bbox centre), so negating it pushes the
    // pivot UP from the nose bridge, placing the mask's upper edge right there.
    const anchor = noseBridge.clone();
    anchor.addScaledVector(yAxis, -(scale * MODEL_EYE_Y));

    // Fine-tune offsets — all in faceWidth units
    anchor.addScaledVector(xAxis, faceWidth * adjust.offsetX);
    anchor.addScaledVector(yAxis, noseToChin * adjust.offsetY);
    anchor.addScaledVector(zAxis, faceWidth * adjust.offsetZ);

    // ── Head-turn clipping (mirrors SunglassFilter approach) ──────────────────
    const yaw = rightEar.z - leftEar.z;  // positive = face turning to its own left
    const YAW_START = 5, YAW_FULL = 25;

    const leftFactor = THREE.MathUtils.clamp((yaw - YAW_START) / (YAW_FULL - YAW_START), 0, 1);
    const rightFactor = THREE.MathUtils.clamp((-yaw - YAW_START) / (YAW_FULL - YAW_START), 0, 1);

    // Each plane slides in from 1× faceWidth beyond its cheek to the cheek edge
    const leftOrigin = leftCheek.clone().addScaledVector(xAxis, THREE.MathUtils.lerp(-faceWidth, 0, leftFactor));
    const rightOrigin = rightCheek.clone().addScaledVector(xAxis, THREE.MathUtils.lerp(faceWidth, 0, rightFactor));

    const leftPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(xAxis.clone(), leftOrigin);
    const rightPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(xAxis.clone().negate(), rightOrigin);

    pivot.traverse((node) => {
        if (node.isMesh) node.material.clippingPlanes = [leftPlane, rightPlane];
    });

    // ── Apply ─────────────────────────────────────────────────────────────────
    pivot.position.copy(anchor);
    pivot.quaternion.copy(quaternion);
    pivot.scale.setScalar(scale);

    renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Slider config
// ---------------------------------------------------------------------------
const ADJUST_DEFAULTS = { scale: 2.0, offsetX: 0.0, offsetY: -0.07, offsetZ: -0.37 };
// scale=1.0 → mask width = cheek-to-cheek; anchor = nose bridge → mask upper edge

const SLIDERS = [
    { key: "scale", label: "Scale", min: 0.3, max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
    { key: "offsetX", label: "Offset X", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
    { key: "offsetY", label: "Offset Y", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
    { key: "offsetZ", label: "Offset Z", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function MaskFilter() {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const stateRef = useRef(null);
    const adjustRef = useRef({ ...ADJUST_DEFAULTS });
    const [adjust, setAdjust] = useState({ ...ADJUST_DEFAULTS });
    const [phase, setPhase] = useState("init");
    const [errMsg, setErrMsg] = useState("");

    useEffect(() => {
        let active = true, faceMesh = null;

        (async () => {
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: 640, height: 360, facingMode: "user" },
                });
                const video = videoRef.current;
                video.srcObject = stream;
                await video.play();

                const W = video.videoWidth, H = video.videoHeight;
                canvasRef.current.width = W;
                canvasRef.current.height = H;

                stateRef.current = await initScene(canvasRef.current, "/assets/mask.glb");
                if (!active) return;
                setPhase("ready");

                const mp = await import("@mediapipe/face_mesh");
                faceMesh = new mp.FaceMesh({
                    locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
                });
                faceMesh.setOptions({
                    maxNumFaces: 1,
                    refineLandmarks: true,
                    minDetectionConfidence: 0.7,
                    minTrackingConfidence: 0.7,
                });

                // Landmark extrapolation state
                let lmCurr = null, lmVelocity = null, lmTimestamp = 0;
                let sending = false;

                faceMesh.onResults((results) => {
                    if (!active || !stateRef.current) return;
                    const { renderer } = stateRef.current;
                    const lm = results.multiFaceLandmarks?.[0];
                    if (!lm) { renderer.clear(); lmCurr = null; lmVelocity = null; sending = false; return; }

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

                // Detection loop: fire-and-forget, one frame at a time
                const detectLoop = () => {
                    if (!active) return;
                    if (!sending && video.readyState >= 2) {
                        sending = true;
                        faceMesh.send({ image: video });
                    }
                    requestAnimationFrame(detectLoop);
                };

                // Render loop: runs at full 60fps with extrapolated landmarks
                const renderLoop = () => {
                    if (!active) return;
                    if (lmCurr && stateRef.current) {
                        let landmarks = lmCurr;
                        if (lmVelocity) {
                            const age = Math.min((performance.now() - lmTimestamp) / 1000, 0.1);
                            landmarks = lmCurr.map((p, i) => ({
                                x: p.x + lmVelocity[i].x * age,
                                y: p.y + lmVelocity[i].y * age,
                                z: p.z + lmVelocity[i].z * age,
                            }));
                        }
                        updateFrame(stateRef.current, landmarks, adjustRef.current);
                    }
                    requestAnimationFrame(renderLoop);
                };

                detectLoop();
                renderLoop();

            } catch (err) {
                setPhase("error");
                setErrMsg(err.message);
            }
        })();

        return () => {
            active = false;
            faceMesh?.close();
            videoRef.current?.srcObject?.getTracks().forEach((t) => t.stop());
            stateRef.current?.renderer?.dispose();
        };
    }, []);

    const updateAdjust = (key, val) => {
        const next = { ...adjustRef.current, [key]: val };
        adjustRef.current = next;
        setAdjust({ ...next });
    };
    const resetAdjust = () => {
        adjustRef.current = { ...ADJUST_DEFAULTS };
        setAdjust({ ...ADJUST_DEFAULTS });
    };

    return (
        <div className="flex flex-col items-center gap-6 min-h-screen bg-zinc-950 py-8">
            <h1 className="text-white/60 text-sm font-semibold tracking-[0.25em] uppercase">
                Face Mask Filter
            </h1>

            <div className="relative overflow-hidden rounded-[2rem] border border-white/10 shadow-2xl bg-black">
                <video ref={videoRef} playsInline muted className="scale-x-[-1] w-[720px] block" />
                <canvas ref={canvasRef} className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none" />

                {phase !== "ready" && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/70 backdrop-blur-sm">
                        <div className="flex flex-col items-center gap-4 text-white">
                            {phase === "error" ? (
                                <p className="text-red-400 text-sm px-10 text-center">{errMsg || "Something went wrong."}</p>
                            ) : (
                                <>
                                    <div className="w-9 h-9 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                                    <p className="text-white/50 text-sm">Loading face tracking…</p>
                                </>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {phase === "ready" && (
                <div className="bg-white/[0.04] border border-white/[0.07] rounded-2xl p-6 backdrop-blur-sm w-[720px]">
                    <div className="flex items-center justify-between mb-5">
                        <div>
                            <h2 className="text-white/80 text-sm font-medium tracking-wide">Transform</h2>
                            <p className="text-white/25 text-[10px] mt-0.5">
                                Anchor = nose bridge · Y in nose-to-chin units · X/Z in face-width units
                            </p>
                        </div>
                        <button
                            onClick={resetAdjust}
                            className="text-white/30 hover:text-white/60 text-[11px] tracking-[0.15em] uppercase border border-white/10 hover:border-white/25 px-3 py-1.5 rounded-full transition-all duration-200"
                        >
                            Reset
                        </button>
                    </div>

                    <div className="grid grid-cols-4 gap-5">
                        {SLIDERS.map(({ key, label, min, max, step, format }) => {
                            const val = adjust[key];
                            const pct = ((val - min) / (max - min)) * 100;
                            return (
                                <div key={key} className="flex flex-col gap-2.5">
                                    <div className="flex items-center justify-between">
                                        <span className="text-white/55 text-[11px] tracking-wide">{label}</span>
                                        <span className="text-white/35 text-[10px] tabular-nums font-mono">{format(val)}</span>
                                    </div>
                                    <div className="relative h-1.5 bg-white/[0.08] rounded-full">
                                        <div
                                            className="absolute left-0 top-0 h-full rounded-full pointer-events-none bg-white/40"
                                            style={{ width: `${pct}%` }}
                                        />
                                        <input
                                            type="range" min={min} max={max} step={step} value={val}
                                            onChange={(e) => updateAdjust(key, parseFloat(e.target.value))}
                                            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                                        />
                                        <div
                                            className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-lg pointer-events-none ring-1 ring-white/20"
                                            style={{ left: `calc(${pct}% - 7px)` }}
                                        />
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}

            <p className="text-white/25 text-xs">
                {phase === "ready" ? "Mask locked to face — look around freely" : "Initialising MediaPipe & Three.js…"}
            </p>
        </div>
    );
}
