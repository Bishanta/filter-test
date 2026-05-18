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
    const { DRACOLoader } = await import("three/addons/loaders/DRACOLoader.js");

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

    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath("https://www.gstatic.com/draco/versioned/decoders/1.5.6/");
    const loader = new GLTFLoader();
    loader.setDRACOLoader(dracoLoader);
    const gltf = await loader.loadAsync(glbUrl);
    const model = gltf.scene;

    const box = new T.Box3().setFromObject(model);
    const center = box.getCenter(new T.Vector3());
    const size = box.getSize(new T.Vector3());
    model.children[0].position.x -= center.x;
    model.children[0].position.y -= center.y;
    model.children[0].position.z -= center.z;

    model.userData.refWidth = size.x;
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

    const bridge = getV(168);
    const leftTemple = getV(127);
    const rightTemple = getV(356);
    const eyeCenter = new T.Vector3().lerpVectors(getV(133), getV(362), 0.5);

    const xAxis = new T.Vector3().subVectors(rightTemple, leftTemple).normalize();
    const zAxis = new T.Vector3().subVectors(bridge, eyeCenter).normalize();
    const yAxis = new T.Vector3().crossVectors(zAxis, xAxis).normalize();
    zAxis.crossVectors(xAxis, yAxis).normalize();

    const basis = new T.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const targetQuat = new T.Quaternion().setFromRotationMatrix(basis);
    const extraRotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), (params.xRot * Math.PI) / 180);
    targetQuat.multiply(extraRotation);

    const faceWidth = leftTemple.distanceTo(rightTemple);
    const targetScale = (faceWidth / model.userData.refWidth) * params.scale * 0.95;

    const cutPoint = bridge.clone().add(zAxis.clone().multiplyScalar(-200));
    const clipPlane = new T.Plane();
    clipPlane.setFromNormalAndCoplanarPoint(zAxis.clone(), cutPoint);

    // Yaw: positive = face turned to person's right (right temple closer to camera)
    const yaw = rightTemple.z - leftTemple.z;
    const YAW_START = 5;
    const YAW_FULL = 40;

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

    const sinkDepth = faceWidth * 0.1;
    const targetPos = bridge.clone();
    targetPos.add(zAxis.clone().multiplyScalar(-sinkDepth));
    targetPos.add(xAxis.clone().multiplyScalar(params.xShift));
    targetPos.add(yAxis.clone().multiplyScalar(params.yShift));
    targetPos.add(zAxis.clone().multiplyScalar(params.zDepth));

    model.position.copy(targetPos);
    model.quaternion.copy(targetQuat);
    model.scale.setScalar(targetScale);

    const posAttr = occ.geometry.attributes.position;
    for (let i = 0; i < 478; i++) {
        posAttr.setXYZ(i, L[i].x * W - W / 2, -(L[i].y * H - H / 2), -L[i].z * W);
    }
    posAttr.needsUpdate = true;
    renderer.render(scene, cam);
}

export default function NinjaGlassFilter() {
    const videoRef = useRef();
    const canvasRef = useRef();
    const stateRef = useRef();
    const paramsRef = useRef({ scale: 1.2, xShift: 0, yShift: 40, zDepth: -100, xRot: 20 });
    const [params, setParams] = useState(paramsRef.current);

    useEffect(() => {
        let active = true;
        let faceMesh = null;

        const start = async () => {
            const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
            videoRef.current.srcObject = stream;
            await videoRef.current.play();

            const W = videoRef.current.videoWidth, H = videoRef.current.videoHeight;
            canvasRef.current.width = W;
            canvasRef.current.height = H;

            stateRef.current = await initScene(canvasRef.current, "/assets/rayban_silver_opt.glb");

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

                {/* Param overlay — top-left row */}
                <div className="absolute top-3 left-4 flex gap-2">
                    {Object.entries(params).map(([k, v]) => (
                        <div key={k} className="flex flex-col bg-black/50 backdrop-blur-sm rounded-lg px-2.5 py-1">
                            <span className="text-[8px] text-white/40 uppercase tracking-widest leading-none mb-0.5">
                                {PARAM_LABELS[k]}
                            </span>
                            <span className="text-xs font-mono text-white/90 leading-none">
                                {v.toFixed(2)}
                            </span>
                        </div>
                    ))}
                </div>
            </div>

            {/* Sliders */}
            <div className="flex gap-5 mt-6 bg-white/10 px-8 py-5 rounded-3xl backdrop-blur-md">
                {Object.entries(params).map(([k, v]) => {
                    const r = PARAM_RANGES[k];
                    return (
                        <div key={k} className="flex flex-col items-center gap-1 w-32">
                            <label className="text-[10px] text-white/50 uppercase tracking-wider">
                                {PARAM_LABELS[k]}
                            </label>
                            <input
                                type="range"
                                min={r.min}
                                max={r.max}
                                step={r.step}
                                value={v}
                                onChange={e => {
                                    const next = { ...paramsRef.current, [k]: parseFloat(e.target.value) };
                                    paramsRef.current = next;
                                    setParams(next);
                                }}
                                className="accent-indigo-500 w-full"
                            />
                            <div className="flex justify-between w-full mt-0.5">
                                <span className="text-[9px] text-white/30 font-mono">{r.min}</span>
                                <span className="text-[9px] text-white/60 font-mono font-semibold">{v.toFixed(2)}</span>
                                <span className="text-[9px] text-white/30 font-mono">{r.max}</span>
                            </div>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
