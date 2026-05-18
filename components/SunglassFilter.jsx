"use client";
import { useEffect, useRef, useState } from "react";
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
    397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
    172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const OCC_IDX = OVAL.flatMap((v, i) => [4, v, OVAL[(i + 1) % OVAL.length]]);

const PARAM_RANGES = {
    scale: { min: 0.3, max: 3.0, step: 0.05 },
    xShift: { min: -200, max: 200, step: 1 },
    yShift: { min: -200, max: 200, step: 1 },
    zDepth: { min: -300, max: 100, step: 1 },
    xRot: { min: -60, max: 60, step: 0.5 },
};

const PARAM_LABELS = {
    scale: "Scale", xShift: "X Shift", yShift: "Y Shift", zDepth: "Z Depth", xRot: "X Rot",
};

let _T = null;

async function initScene(canvas, glbUrl) {
    const T = _T = await import("three");
    const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");


    const W = canvas.width, H = canvas.height;
    const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(W, H, false);
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.localClippingEnabled = true;


    renderer.toneMapping = T.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.65;

    const cam = new T.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -500, 500);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);

    const scene = new T.Scene();
    scene.add(new T.AmbientLight(0xffffff, 0.8));
    const light = new T.PointLight(0xffffff, 1.5);
    light.position.set(0, 5, 5);
    scene.add(light);

    const pmremGenerator = new T.PMREMGenerator(renderer);
    scene.environment = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;

    const gltf = await new GLTFLoader().loadAsync(glbUrl);
    const model = gltf.scene;

    // Center model geometry so pivot is at the nose bridge
    const box = new T.Box3().setFromObject(model);
    const center = box.getCenter(new T.Vector3());
    const size = box.getSize(new T.Vector3());
    model.children[0].position.x -= center.x;
    model.children[0].position.y -= center.y;
    model.children[0].position.z -= center.z;

    model.userData.refWidth = size.x;
    model.traverse((node) => {
        if (node.isMesh && node.material) {
            node.material.envMapIntensity = 0.35;
        }
    });
    scene.add(model);

    const occGeo = new T.BufferGeometry();
    occGeo.setIndex(OCC_IDX);
    occGeo.setAttribute("position", new T.BufferAttribute(new Float32Array(478 * 3), 3));
    const occ = new T.Mesh(occGeo, new T.MeshBasicMaterial({ colorWrite: false, depthWrite: true }));
    occ.renderOrder = 0;
    scene.add(occ);

    return { renderer, scene, cam, model, occ };
}

function updateFrame(state, L, W, H, params) {
    const T = _T;
    const { model, occ, scene, cam, renderer } = state;

    const getV = (i) => new T.Vector3(L[i].x * W - W / 2, -(L[i].y * H - H / 2), -L[i].z * W);

    // 1. KEY ANCHORS
    const bridge = getV(168);   // Nose bridge
    const noseTip = getV(4);     // Tip of nose
    const leftTemple = getV(127);
    const rightTemple = getV(356);
    const eyeCenter = new T.Vector3().lerpVectors(getV(133), getV(362), 0.5);

    // 2. JEELIZ RIGID BASIS (The Secret to "Sitting")
    // X-Axis: Vector between temples (very stable)
    const xAxis = new T.Vector3().subVectors(rightTemple, leftTemple).normalize();

    // Z-Axis (Forward): Vector from Eye Center through the Bridge
    // This ensures the glasses always point exactly where the face is "looking"
    const zAxis = new T.Vector3().subVectors(bridge, eyeCenter).normalize();

    // Y-Axis (Up): Cross product to ensure perfect orthogonality
    const yAxis = new T.Vector3().crossVectors(zAxis, xAxis).normalize();
    // Re-correct Z to be perpendicular to X and Y
    zAxis.crossVectors(xAxis, yAxis).normalize();

    const basis = new T.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const targetQuat = new T.Quaternion().setFromRotationMatrix(basis);

    const xRotRad = (params.xRot * Math.PI) / 180; // Convert degrees to radians
    const extraRotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), xRotRad);
    targetQuat.multiply(extraRotation); // Apply the rotation locally to the glasses

    // 3. SCALE (Tighter fit)
    const faceWidth = leftTemple.distanceTo(rightTemple);
    const targetScale = (faceWidth / model.userData.refWidth) * params.scale * 0.95;


    // 1. Define a point exactly where the cut should happen.
    // We take the bridge and move BACKWARDS along the face's Z-axis.
    // Adjust the -30 value: -10 = cut near eyes, -50 = cut near back of head.
    const cutPoint = bridge.clone().add(zAxis.clone().multiplyScalar(-150));
    const clipPlane = new T.Plane();
    clipPlane.setFromNormalAndCoplanarPoint(zAxis.clone(), cutPoint);

    // Yaw: positive = face turned to person's left (left temple farther from camera)
    const yaw = rightTemple.z - leftTemple.z;
    const YAW_START = 5;
    const YAW_FULL = 20;

    // Left arm: hide when face turns right
    const leftFactor = Math.max(0, Math.min(1, (yaw - YAW_START) / (YAW_FULL - YAW_START)));
    const leftArmPlanePos = leftTemple.clone().add(
        xAxis.clone().multiplyScalar(T.MathUtils.lerp(-faceWidth * 2, 0, leftFactor))
    );
    const leftArmPlane = new T.Plane();
    leftArmPlane.setFromNormalAndCoplanarPoint(xAxis.clone(), leftArmPlanePos);

    // Right arm: hide when face turns left
    const rightFactor = Math.max(0, Math.min(1, (-yaw - YAW_START) / (YAW_FULL - YAW_START)));
    const rightArmPlanePos = rightTemple.clone().add(
        xAxis.clone().multiplyScalar(T.MathUtils.lerp(faceWidth * 2, 0, rightFactor))
    );
    const rightArmPlane = new T.Plane();
    rightArmPlane.setFromNormalAndCoplanarPoint(xAxis.clone().negate(), rightArmPlanePos);

    model.traverse((node) => {
        if (node.isMesh) {
            node.material.clippingPlanes = [clipPlane, leftArmPlane, rightArmPlane];
            node.material.clipShadows = true;
        }
    });
    // 4. POSITIONING (The "Sink" Logic)
    const targetPos = bridge.clone();

    // Sinking the glasses into the skin landmarks (landmarks are on surface, glasses sit 'in')
    // We move the model backwards along its OWN Z-axis
    const sinkDepth = faceWidth * 0.1; // 10% of face width depth
    targetPos.add(zAxis.clone().multiplyScalar(-sinkDepth));

    // Manual fine-tuning from UI
    targetPos.add(xAxis.clone().multiplyScalar(params.xShift));
    targetPos.add(yAxis.clone().multiplyScalar(params.yShift));
    targetPos.add(zAxis.clone().multiplyScalar(params.zDepth));

    // 5. APPLY (direct — no lag)
    model.position.copy(targetPos);
    model.quaternion.copy(targetQuat);
    model.scale.setScalar(targetScale);

    // 6. UPDATE OCCLUDER (Pin to face)
    const posAttr = occ.geometry.attributes.position;
    for (let i = 0; i < 478; i++) {
        posAttr.setXYZ(i, L[i].x * W - W / 2, -(L[i].y * H - H / 2), -L[i].z * W);
    }
    posAttr.needsUpdate = true;

    renderer.render(scene, cam);
}

export default function SunglassesFilter() {
    const videoRef = useRef();
    const canvasRef = useRef();
    const stateRef = useRef();
    const paramsRef = useRef({ scale: 1.2, xShift: 0, yShift: 40, zDepth: -130, xRot: 20 });
    const [params, setParams] = useState(paramsRef.current);

    useEffect(() => {
        let active = true;
        let faceMesh = null;

        const start = async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
            videoRef.current.srcObject = stream;
            await videoRef.current.play();

            const W = videoRef.current.videoWidth, H = videoRef.current.videoHeight;
            canvasRef.current.width = W; canvasRef.current.height = H;

            stateRef.current = await initScene(canvasRef.current, "/assets/rayban-smoky.glb");

            const mp = await import("@mediapipe/face_mesh");
            faceMesh = new mp.FaceMesh({ locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}` });
            faceMesh.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: 0.7, minTrackingConfidence: 0.7 });

            let lmCurr = null, lmVelocity = null, lmTimestamp = 0;
            let sending = false;

            faceMesh.onResults((res) => {
                if (!active) return;
                const lm = res.multiFaceLandmarks?.[0];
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

            const detectLoop = () => {
                if (!active) return;
                if (!sending && videoRef.current.readyState >= 2) {
                    sending = true;
                    faceMesh.send({ image: videoRef.current });
                }
                requestAnimationFrame(detectLoop);
            };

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
                    updateFrame(stateRef.current, landmarks, W, H, paramsRef.current);
                }
                requestAnimationFrame(renderLoop);
            };

            detectLoop();
            renderLoop();
        };

        start();
        return () => {
            active = false;
            faceMesh?.close();
            videoRef.current?.srcObject?.getTracks().forEach(t => t.stop());
        };
    }, []);

    return (
        <div className="flex flex-col items-center justify-center min-h-screen bg-black">
            <div className="relative overflow-hidden rounded-[3rem] border-8 border-white/10 shadow-2xl">
                <video ref={videoRef} playsInline muted className="scale-x-[-1] w-[800px]" />
                <canvas ref={canvasRef} className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none" />
            </div>

            <div className="flex gap-6 mt-8 bg-white/10 p-6 rounded-3xl backdrop-blur-md">
                {Object.keys(params).map(k => (
                    <div key={k} className="flex flex-col items-center">
                        <label className="text-[10px] text-white/50 uppercase mb-2">{k}</label>
                        <input
                            type="range"
                            min={k === 'scale' ? 0.5 : -50}
                            max={k === 'scale' ? 2 : 50}
                            step="0.1"
                            value={params[k]}
                            onChange={e => {
                                const next = { ...paramsRef.current, [k]: parseFloat(e.target.value) };
                                paramsRef.current = next;
                                setParams(next);
                            }}
                            className="accent-indigo-500 w-32"
                        />
                    </div>
                ))}
            </div>
        </div>
    );
}