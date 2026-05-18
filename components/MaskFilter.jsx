"use client";
import { useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// MediaPipe Face Mesh landmark indices (478-point model)
// ---------------------------------------------------------------------------
const LM = {
    NOSE_TIP: 4,
    NOSE_BRIDGE: 168,
    LEFT_CHEEK: 234,   // outer-left cheek (face's own left)
    RIGHT_CHEEK: 454,   // outer-right cheek (face's own right)
    CHIN: 152,
    FOREHEAD: 10,
    UPPER_LIP: 13,
    LEFT_EAR: 127,
    RIGHT_EAR: 356,
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Convert a single MediaPipe landmark (normalized 0-1) into Three.js world
 * coordinates that match an OrthographicCamera set to pixel space.
 *
 * With an orthographic camera  left=-W/2 right=W/2 top=H/2 bottom=-H/2
 * one world unit == one pixel.  No perspective divide needed — the camera
 * handles depth purely for Z-ordering, not for position.
 */
function lmToWorld(landmark, W, H, THREE) {
    return new THREE.Vector3(
        (landmark.x - 0.5) * W,   // centre H: [-W/2, W/2]
        -(landmark.y - 0.5) * H,  // centre V, flip Y: [H/2, -H/2]
        -landmark.z * W,           // depth (MediaPipe z is same scale as x)
    );
}

/**
 * Build an orthonormal face basis from stable landmarks.
 * Returns { xAxis, yAxis, zAxis, quaternion }.
 */
function buildFaceBasis(L, W, H, THREE) {
    const get = (i) => lmToWorld(L[i], W, H, THREE);

    const leftCheek = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const chin = get(LM.CHIN);
    const forehead = get(LM.FOREHEAD);

    // X: strictly horizontal across the cheeks (most stable landmark pair)
    const xAxis = new THREE.Vector3()
        .subVectors(rightCheek, leftCheek)
        .normalize();

    // Y (raw): chin → forehead
    const yRaw = new THREE.Vector3()
        .subVectors(forehead, chin)
        .normalize();

    // Z: face normal, pointing toward camera (right-hand rule)
    const zAxis = new THREE.Vector3()
        .crossVectors(xAxis, yRaw)
        .normalize();

    // Y (corrected): ensures perfect orthogonality
    const yAxis = new THREE.Vector3()
        .crossVectors(zAxis, xAxis)
        .normalize();

    const rotMatrix = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(rotMatrix);

    return { xAxis, yAxis, zAxis, quaternion };
}

// ---------------------------------------------------------------------------
// Scene initialisation
// ---------------------------------------------------------------------------
async function initScene(canvas, glbUrl) {
    const W = canvas.width;
    const H = canvas.height;

    const THREE = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");

    // ── Renderer ──────────────────────────────────────────────────────────────
    const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        premultipliedAlpha: false,
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);

    // ── Camera ────────────────────────────────────────────────────────────────
    // OrthographicCamera with pixel-space coordinates.
    // This is the KEY fix:  no perspective divide means the
    // landmark → world transform is a simple linear mapping,
    // so the 3-D model always sits exactly where the face is.
    const camera = new THREE.OrthographicCamera(
        -W / 2, W / 2,   // left, right
        H / 2, -H / 2,   // top,  bottom  (Y is up in Three.js)
        -500, 500,      // near, far  (negative near allows objects at z=0)
    );
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);

    // ── Scene & lights ────────────────────────────────────────────────────────
    const scene = new THREE.Scene();

    scene.add(new THREE.AmbientLight(0xffffff, 1.8));

    const frontLight = new THREE.DirectionalLight(0xffffff, 3.5);
    frontLight.position.set(0, 0.4, 1);
    scene.add(frontLight);

    const rimLight = new THREE.DirectionalLight(0xaaccff, 1.2);
    rimLight.position.set(-1, 1, 0.5);
    scene.add(rimLight);

    const underFill = new THREE.DirectionalLight(0xffffff, 0.6);
    underFill.position.set(0, -1, 0.5);
    scene.add(underFill);

    // ── Load mask model ───────────────────────────────────────────────────────
    const gltf = await new GLTFLoader().loadAsync(glbUrl);
    const model = gltf.scene;

    // Compute bounding box in model's local space (before any transform)
    const bbox = new THREE.Box3().setFromObject(model);
    const center = bbox.getCenter(new THREE.Vector3());
    const size = bbox.getSize(new THREE.Vector3());

    // Shift model so its geometric centre is at the group origin.
    // We set model.position so the group's (0,0,0) is the mask centre.
    model.position.sub(center);

    // Store reference dimensions for scale computation
    model.userData.refWidth = size.x;
    model.userData.refHeight = size.y;

    // Wrap in a pivot group.  All face-tracking transforms go on `pivot`;
    // `model` just handles the centring offset.
    const pivot = new THREE.Group();
    pivot.add(model);
    scene.add(pivot);

    return { THREE, renderer, scene, camera, pivot, W, H };
}

// ---------------------------------------------------------------------------
// Per-frame update
// ---------------------------------------------------------------------------
function updateFrame(state, landmarks) {
    const { THREE, renderer, scene, camera, pivot, W, H } = state;

    const get = (i) => lmToWorld(landmarks[i], W, H, THREE);

    // ── Build face transform ──────────────────────────────────────────────────
    const { zAxis, quaternion } = buildFaceBasis(landmarks, W, H, THREE);

    // ── Scale ─────────────────────────────────────────────────────────────────
    // Drive scale by cheek-to-cheek pixel distance so the mask always spans
    // the full face width regardless of how close the user is to the camera.
    const leftCheek = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const faceWidth = leftCheek.distanceTo(rightCheek);

    const model = pivot.children[0];
    const refWidth = model?.userData.refWidth ?? 1;
    // 1.05 gives ~5% extra width so the mask edges clear the cheeks
    const scale = (faceWidth / refWidth) * 1.05;

    // ── Position ──────────────────────────────────────────────────────────────
    // The natural resting position of a surgical mask is centred between
    // the nose tip and the middle of the upper lip.
    const noseTip = get(LM.NOSE_TIP);
    const upperLip = get(LM.UPPER_LIP);

    // 45% toward upper lip puts the mask centre just below the nose tip
    const anchor = new THREE.Vector3().lerpVectors(noseTip, upperLip, 0.45);

    // Small forward push along the face normal so the mask sits ON the skin
    // rather than inside it (4% of face width ≈ a few mm at typical distances)
    anchor.addScaledVector(zAxis, faceWidth * 0.04);

    // ── Apply transforms DIRECTLY — no lerp, no float ─────────────────────────
    pivot.position.copy(anchor);
    pivot.quaternion.copy(quaternion);
    pivot.scale.setScalar(scale);

    renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// React component
// ---------------------------------------------------------------------------
export default function MaskFilter() {
    const videoRef = useRef(null);
    const canvasRef = useRef(null);
    const stateRef = useRef(null);
    const [phase, setPhase] = useState("init"); // init | ready | error
    const [errMsg, setErrMsg] = useState("");

    useEffect(() => {
        let active = true;
        let faceMesh = null;

        (async () => {
            try {
                // ── Camera stream ───────────────────────────────────────────────────
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: { width: 1280, height: 720, facingMode: "user" },
                });
                const video = videoRef.current;
                video.srcObject = stream;
                await video.play();

                const W = video.videoWidth;
                const H = video.videoHeight;
                canvasRef.current.width = W;
                canvasRef.current.height = H;

                // ── Three.js scene ──────────────────────────────────────────────────
                // Place your generated mask.glb in public/assets/mask.glb
                stateRef.current = await initScene(canvasRef.current, "/assets/mask.glb");
                if (!active) return;
                setPhase("ready");

                // ── MediaPipe Face Mesh ─────────────────────────────────────────────
                const mp = await import("@mediapipe/face_mesh");
                faceMesh = new mp.FaceMesh({
                    locateFile: (f) =>
                        `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
                });
                faceMesh.setOptions({
                    maxNumFaces: 1,
                    refineLandmarks: true,
                    minDetectionConfidence: 0.7,
                    minTrackingConfidence: 0.7,
                });

                faceMesh.onResults((results) => {
                    if (!active || !stateRef.current) return;
                    const { renderer, scene, camera } = stateRef.current;

                    if (!results.multiFaceLandmarks?.[0]) {
                        // No face detected — clear canvas
                        renderer.clear();
                        return;
                    }

                    updateFrame(stateRef.current, results.multiFaceLandmarks[0]);
                });

                // Render loop
                const loop = async () => {
                    if (!active) return;
                    if (video.readyState >= 2) {
                        await faceMesh.send({ image: video });
                    }
                    requestAnimationFrame(loop);
                };
                loop();

            } catch (err) {
                setPhase("error");
                setErrMsg(err.message);
            }
        })();

        return () => {
            active = false;
            faceMesh?.close();
            // Stop camera tracks
            const v = videoRef.current;
            if (v?.srcObject) v.srcObject.getTracks().forEach((t) => t.stop());
            // Dispose Three.js
            stateRef.current?.renderer?.dispose();
        };
    }, []);

    return (
        <div className="flex flex-col items-center gap-6 min-h-screen bg-zinc-950 py-8">
            {/* Title */}
            <h1 className="text-white/60 text-sm font-semibold tracking-[0.25em] uppercase">
                Face Mask Filter
            </h1>

            {/* Main viewport */}
            <div className="relative overflow-hidden rounded-[2rem] border border-white/10 shadow-2xl bg-black">
                {/* Video feed (CSS-mirrored so it looks like a selfie camera) */}
                <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="scale-x-[-1] w-[720px] block"
                />

                {/* Three.js canvas overlay — also CSS-mirrored to match the video */}
                <canvas
                    ref={canvasRef}
                    className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none"
                />

                {/* Loading / error overlay */}
                {phase !== "ready" && (
                    <div className="absolute inset-0 flex items-center justify-center bg-black/70 backdrop-blur-sm">
                        <div className="flex flex-col items-center gap-4 text-white">
                            {phase === "error" ? (
                                <p className="text-red-400 text-sm px-10 text-center">
                                    {errMsg || "Something went wrong."}
                                </p>
                            ) : (
                                <>
                                    <div className="w-9 h-9 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                                    <p className="text-white/50 text-sm">
                                        Loading face tracking…
                                    </p>
                                </>
                            )}
                        </div>
                    </div>
                )}
            </div>

            {/* Status hint */}
            <p className="text-white/25 text-xs">
                {phase === "ready"
                    ? "Mask locked to face — look around freely"
                    : "Initialising MediaPipe & Three.js…"}
            </p>
        </div>
    );
}