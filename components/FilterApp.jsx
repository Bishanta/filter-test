"use client";
import { useEffect, useRef, useState, useCallback } from "react";

// ─── Occluder geometry for glasses ────────────────────────────────────────────
const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
  397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
  172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const OCC_IDX = OVAL.flatMap((v, i) => [4, v, OVAL[(i + 1) % OVAL.length]]);
const FOV = 35;
const LERP = 0.4;

const LM = {
  NOSE_TIP: 4, NOSE_BRIDGE: 168,
  LEFT_CHEEK: 234, RIGHT_CHEEK: 454,
  CHIN: 152, FOREHEAD: 10,
  UPPER_LIP: 13, LEFT_EAR: 127, RIGHT_EAR: 356,
};

// ─── Filter configurations ────────────────────────────────────────────────────
const FILTERS = {
  sunglass: {
    label: "Sun Glass",
    glb: "/assets/rayban.glb",
    type: "glass",
    env: { exposure: 1.2, ambientIntensity: 1.8, pointIntensity: 6, pointColor: 0xfff5e0 },
    defaults: { scale: -2, xShift: 0, yShift: 40, zDepth: -130, xRot: 20 },
    ranges: {
      scale: { min: 0.3, max: 3.0, step: 0.05 },
      xShift: { min: -200, max: 200, step: 1 },
      yShift: { min: -200, max: 200, step: 1 },
      zDepth: { min: -300, max: 100, step: 1 },
      xRot: { min: -60, max: 60, step: 0.5 },
    },
  },
  ninja: {
    label: "Ninja Glass",
    glb: "/assets/rayban_silver.glb",
    type: "glass",
    env: { exposure: 0.6, ambientIntensity: 0.8, pointIntensity: 2, pointColor: 0xc0d8ff },
    defaults: { scale: 1.2, xShift: 0, yShift: 40, zDepth: -130, xRot: 20 },
    ranges: {
      scale: { min: 0.3, max: 3.0, step: 0.05 },
      xShift: { min: -200, max: 200, step: 1 },
      yShift: { min: -200, max: 200, step: 1 },
      zDepth: { min: -300, max: 100, step: 1 },
      xRot: { min: -60, max: 60, step: 0.5 },
    },
  },
  mask: {
    label: "Mask",
    glb: "/assets/mask.glb",
    type: "mask",
    defaults: { scale: 1.05, yLerp: 0.45, zPush: 0.04 },
    ranges: {
      scale: { min: 0.5, max: 2.0, step: 0.05 },
      yLerp: { min: 0.0, max: 1.0, step: 0.01 },
      zPush: { min: 0.0, max: 0.20, step: 0.005 },
    },
  },
};

// ─── Shared Three.js ref (set on first glass init) ────────────────────────────
let _T = null;

// ─── Glass scene ──────────────────────────────────────────────────────────────
async function initGlassScene(canvas, glbUrl, env) {
  const T = _T = await import("three");
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const { RoomEnvironment } = await import("three/addons/environments/RoomEnvironment.js");

  const W = canvas.width, H = canvas.height;
  const renderer = new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.localClippingEnabled = true;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = env.exposure;

  const dist = H / (2 * Math.tan((FOV * Math.PI) / 360));
  const cam = new T.PerspectiveCamera(FOV, W / H, 0.1, dist * 10);
  cam.position.set(0, 0, dist);

  const scene = new T.Scene();
  scene.add(new T.AmbientLight(0xffffff, env.ambientIntensity));
  const ptLight = new T.PointLight(env.pointColor, env.pointIntensity);
  ptLight.position.set(0, 5, 5);
  scene.add(ptLight);
  const pmrem = new T.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const gltf = await new GLTFLoader().loadAsync(glbUrl);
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

  return { type: "glass", renderer, scene, cam, model, occ };
}

function updateGlassFrame(state, L, W, H, params) {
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
  const extraRot = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), (params.xRot * Math.PI) / 180);
  targetQuat.multiply(extraRot);

  const faceWidth = leftTemple.distanceTo(rightTemple);
  const targetScale = (faceWidth / model.userData.refWidth) * params.scale * 0.95;

  const cutPoint = bridge.clone().add(zAxis.clone().multiplyScalar(-150));
  const clipPlane = new T.Plane();
  clipPlane.setFromNormalAndCoplanarPoint(zAxis.clone(), cutPoint);
  model.traverse((node) => {
    if (node.isMesh) {
      node.material.clippingPlanes = [clipPlane];
      node.material.clipShadows = true;
    }
  });

  const targetPos = bridge.clone();
  targetPos.add(zAxis.clone().multiplyScalar(-(faceWidth * 0.1)));
  targetPos.add(xAxis.clone().multiplyScalar(params.xShift));
  targetPos.add(yAxis.clone().multiplyScalar(params.yShift));
  targetPos.add(zAxis.clone().multiplyScalar(params.zDepth));

  model.position.lerp(targetPos, LERP);
  model.quaternion.slerp(targetQuat, LERP);
  model.scale.setScalar(T.MathUtils.lerp(model.scale.x, targetScale, LERP));

  const posAttr = occ.geometry.attributes.position;
  for (let i = 0; i < 478; i++) {
    posAttr.setXYZ(i, L[i].x * W - W / 2, -(L[i].y * H - H / 2), -L[i].z * W);
  }
  posAttr.needsUpdate = true;
  renderer.render(scene, cam);
}

// ─── Mask scene ───────────────────────────────────────────────────────────────
function lmToWorld(lm, W, H, THREE) {
  return new THREE.Vector3((lm.x - 0.5) * W, -(lm.y - 0.5) * H, -lm.z * W);
}

function buildFaceBasis(L, W, H, THREE) {
  const get = (i) => lmToWorld(L[i], W, H, THREE);
  const xAxis = new THREE.Vector3().subVectors(get(LM.RIGHT_CHEEK), get(LM.LEFT_CHEEK)).normalize();
  const yRaw = new THREE.Vector3().subVectors(get(LM.FOREHEAD), get(LM.CHIN)).normalize();
  const zAxis = new THREE.Vector3().crossVectors(xAxis, yRaw).normalize();
  const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
  const quaternion = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
  return { xAxis, yAxis, zAxis, quaternion };
}

async function initMaskScene(canvas, glbUrl) {
  const W = canvas.width, H = canvas.height;
  const THREE = await import("three");
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(W, H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);

  const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -500, 500);
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.8));
  const front = new THREE.DirectionalLight(0xffffff, 3.5);
  front.position.set(0, 0.4, 1);
  scene.add(front);
  const rim = new THREE.DirectionalLight(0xaaccff, 1.2);
  rim.position.set(-1, 1, 0.5);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xffffff, 0.6);
  fill.position.set(0, -1, 0.5);
  scene.add(fill);

  const gltf = await new GLTFLoader().loadAsync(glbUrl);
  const model = gltf.scene;
  const bbox = new THREE.Box3().setFromObject(model);
  const center = bbox.getCenter(new THREE.Vector3());
  const size = bbox.getSize(new THREE.Vector3());
  model.position.sub(center);
  model.userData.refWidth = size.x;

  const pivot = new THREE.Group();
  pivot.add(model);
  scene.add(pivot);

  return { type: "mask", THREE, renderer, scene, camera, pivot, W, H };
}

function updateMaskFrame(state, L, params) {
  const { THREE, renderer, scene, camera, pivot, W, H } = state;
  const get = (i) => lmToWorld(L[i], W, H, THREE);
  const { zAxis, quaternion } = buildFaceBasis(L, W, H, THREE);

  const faceWidth = get(LM.LEFT_CHEEK).distanceTo(get(LM.RIGHT_CHEEK));
  const refWidth = pivot.children[0]?.userData.refWidth ?? 1;
  const scale = (faceWidth / refWidth) * params.scale;

  const anchor = new THREE.Vector3().lerpVectors(get(LM.NOSE_TIP), get(LM.UPPER_LIP), params.yLerp);
  anchor.addScaledVector(zAxis, faceWidth * params.zPush);

  pivot.position.copy(anchor);
  pivot.quaternion.copy(quaternion);
  pivot.scale.setScalar(scale);
  renderer.render(scene, camera);
}

// ─── Param label formatting ───────────────────────────────────────────────────
const PARAM_LABELS = {
  scale: "Scale", xShift: "X Shift", yShift: "Y Shift",
  zDepth: "Z Depth", xRot: "X Rot", yLerp: "Y Lerp", zPush: "Z Push",
};

// ─── Main component ───────────────────────────────────────────────────────────
export default function FilterApp() {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const stateRef = useRef(null);
  const paramsRef = useRef({ ...FILTERS.sunglass.defaults });
  const activeIdRef = useRef("sunglass");
  const dimRef = useRef({ W: 0, H: 0 });
  const switchingRef = useRef(false);

  const [activeFilter, setActiveFilter] = useState("sunglass");
  const [params, setParams] = useState({ ...FILTERS.sunglass.defaults });
  const [loading, setLoading] = useState(true);
  const [switching, setSwitching] = useState(false);

  // Sync paramsRef on every slider change (runs at render time)
  paramsRef.current = params;

  const switchFilter = useCallback(async (id) => {
    if (id === activeIdRef.current || switchingRef.current) return;
    switchingRef.current = true;
    setSwitching(true);

    stateRef.current?.renderer?.dispose();
    stateRef.current = null;

    const cfg = FILTERS[id];
    const newParams = { ...cfg.defaults };

    // Update the ref IMMEDIATELY so the first frame of the new scene
    // uses the correct default params — before React has re-rendered.
    paramsRef.current = newParams;
    activeIdRef.current = id;

    setActiveFilter(id);
    setParams(newParams);

    try {
      if (cfg.type === "glass") {
        stateRef.current = await initGlassScene(canvasRef.current, cfg.glb, cfg.env);
      } else {
        stateRef.current = await initMaskScene(canvasRef.current, cfg.glb);
      }
    } finally {
      setSwitching(false);
      switchingRef.current = false;
    }
  }, []);

  useEffect(() => {
    let active = true;
    let faceMesh = null;

    (async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } });
      videoRef.current.srcObject = stream;
      await videoRef.current.play();

      const W = videoRef.current.videoWidth;
      const H = videoRef.current.videoHeight;
      canvasRef.current.width = W;
      canvasRef.current.height = H;
      dimRef.current = { W, H };

      const cfg = FILTERS.sunglass;
      stateRef.current = await initGlassScene(canvasRef.current, cfg.glb, cfg.env);
      setLoading(false);

      const mp = await import("@mediapipe/face_mesh");
      faceMesh = new mp.FaceMesh({
        locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
      });
      faceMesh.setOptions({ maxNumFaces: 1, refineLandmarks: true, minDetectionConfidence: 0.7, minTrackingConfidence: 0.7 });

      faceMesh.onResults((res) => {
        if (!active || !stateRef.current || !res.multiFaceLandmarks?.[0]) return;
        const { W, H } = dimRef.current;
        const state = stateRef.current;
        const p = paramsRef.current;
        if (state.type === "glass") {
          updateGlassFrame(state, res.multiFaceLandmarks[0], W, H, p);
        } else {
          updateMaskFrame(state, res.multiFaceLandmarks[0], p);
        }
      });

      const loop = async () => {
        if (!active) return;
        if (videoRef.current?.readyState >= 2) {
          await faceMesh.send({ image: videoRef.current });
        }
        requestAnimationFrame(loop);
      };
      loop();
    })();

    return () => {
      active = false;
      faceMesh?.close();
      stateRef.current?.renderer?.dispose();
    };
  }, []);

  const cfg = FILTERS[activeFilter];

  return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-zinc-950 gap-6 py-8">

      {/* Filter switcher */}
      <div className="flex gap-3">
        {Object.entries(FILTERS).map(([id, f]) => (
          <button
            key={id}
            onClick={() => switchFilter(id)}
            disabled={switching}
            className={`px-5 py-2 rounded-full text-sm font-semibold tracking-wide transition-all disabled:opacity-40 ${activeFilter === id
              ? "bg-indigo-600 text-white shadow-lg shadow-indigo-500/30 scale-105"
              : "bg-white/10 text-white/60 hover:bg-white/20"
              }`}
          >
            {f.label}
          </button>
        ))}
      </div>

      {/* Video viewport */}
      <div className="relative overflow-hidden rounded-[2rem] border border-white/10 shadow-2xl bg-black">
        <video ref={videoRef} playsInline muted className="scale-x-[-1] w-[800px] block" />
        <canvas ref={canvasRef} className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none" />

        {/* Param value overlay — top-left row */}
        {!loading && !switching && (
          <div className="absolute top-3 left-4 flex gap-3 flex-wrap">
            {Object.entries(params).map(([k, v]) => (
              <div key={k} className="flex flex-col bg-black/50 backdrop-blur-sm rounded-lg px-2.5 py-1">
                <span className="text-[8px] text-white/40 uppercase tracking-widest leading-none mb-0.5">
                  {PARAM_LABELS[k] ?? k}
                </span>
                <span className="text-xs font-mono text-white/90 leading-none">
                  {v.toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Loading / switching overlay */}
        {(loading || switching) && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/60 backdrop-blur-sm">
            <div className="flex flex-col items-center gap-3">
              <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-white animate-spin" />
              <p className="text-white/50 text-sm">
                {loading ? "Initialising…" : `Loading ${cfg.label}…`}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* Sliders */}
      {!loading && (
        <div className="flex gap-4 bg-white/5 px-8 py-5 rounded-3xl backdrop-blur-md flex-wrap justify-center">
          {Object.entries(params).map(([k, v]) => {
            const r = cfg.ranges[k];
            return (
              <div key={k} className="flex flex-col items-center gap-1 w-32">
                <label className="text-[10px] text-white/50 uppercase tracking-wider">
                  {PARAM_LABELS[k] ?? k}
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
      )}
    </div>
  );
}
