"use client";
import { useEffect, useRef, useState } from "react";

// ---------------------------------------------------------------------------
// MediaPipe landmark indices
// ---------------------------------------------------------------------------
const LM = {
    LEFT_CHEEK:  234,
    RIGHT_CHEEK: 454,
    CHIN:        152,
    FOREHEAD:    10,
    LEFT_EAR:    127,
    RIGHT_EAR:   356,
    R_IRIS:      468,
    L_IRIS:      473,
    MOUTH_TOP:      13,
    MOUTH_BOT:      14,
    L_MOUTH_CORNER: 61,
    R_MOUTH_CORNER: 291,
    L_EYE_TOP:      159,
    L_EYE_BOT:      145,
    R_EYE_TOP:      386,
    R_EYE_BOT:      374,
};

// ---------------------------------------------------------------------------
// Lip landmark paths (copied from MakeupFilter)
// ---------------------------------------------------------------------------
const LIPS_OUTER = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const LIPS_INNER = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];

const lp2d = (L, i, W, H) => [L[i].x * W, L[i].y * H];

function tracePath(ctx, pts, close = false) {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    if (close) ctx.closePath();
}

function drawLipstick(mainCtx, lipCanvas, L, W, H, opacity) {
    if (opacity < 0.01) return;
    const lCtx = lipCanvas.getContext("2d");
    lCtx.clearRect(0, 0, W, H);

    tracePath(lCtx, LIPS_OUTER.map(i => lp2d(L, i, W, H)), true);
    lCtx.fillStyle = "rgb(225, 175, 148)"; // bright nude
    lCtx.fill();

    tracePath(lCtx, LIPS_INNER.map(i => lp2d(L, i, W, H)), true);
    lCtx.globalCompositeOperation = "destination-out";
    lCtx.fillStyle = "black";
    lCtx.fill();
    lCtx.globalCompositeOperation = "source-over";

    const top = lp2d(L, 0, W, H);
    const bot = lp2d(L, 17, W, H);
    const hlX = (top[0] + bot[0]) * 0.5;
    const hlY = top[1] + (bot[1] - top[1]) * 0.22;
    const hlR = Math.hypot(top[0] - bot[0], top[1] - bot[1]) * 0.20;
    const hlG = lCtx.createRadialGradient(hlX, hlY, 0, hlX, hlY, hlR);
    hlG.addColorStop(0, "rgba(255, 230, 210, 0.35)");
    hlG.addColorStop(1, "rgba(255, 230, 210, 0)");
    lCtx.beginPath();
    lCtx.arc(hlX, hlY, hlR, 0, Math.PI * 2);
    lCtx.fillStyle = hlG;
    lCtx.fill();

    mainCtx.save();
    mainCtx.globalAlpha = opacity * 0.88;
    mainCtx.drawImage(lipCanvas, 0, 0);
    mainCtx.restore();
}

// ---------------------------------------------------------------------------
// Face-oval contour (36 landmarks) — used for stencil clipping
// ---------------------------------------------------------------------------
const FACE_OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454,
    323, 361, 288, 397, 365, 379, 378, 400, 377,
    152, 148, 176, 149, 150, 136, 172,  58, 132,
     93, 234, 127, 162,  21,  54, 103,  67, 109,
];

function buildOvalIndices(n) {
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(n, i, (i + 1) % n);
    return new Uint16Array(idx);
}

function updateOvalGeometry(geom, landmarks, W, H) {
    const pos = geom.attributes.position.array;
    let cx = 0, cy = 0;
    for (let j = 0; j < FACE_OVAL.length; j++) {
        const lm = landmarks[FACE_OVAL[j]];
        const x = (lm.x - 0.5) * W;
        const y = -(lm.y - 0.5) * H;
        pos[j * 3] = x; pos[j * 3 + 1] = y; pos[j * 3 + 2] = 0;
        cx += x; cy += y;
    }
    const n = FACE_OVAL.length;
    pos[n * 3] = cx / n; pos[n * 3 + 1] = cy / n; pos[n * 3 + 2] = 0;
    geom.attributes.position.needsUpdate = true;
}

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

    const leftCheek  = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const chin       = get(LM.CHIN);
    const forehead   = get(LM.FOREHEAD);

    const xAxis = new THREE.Vector3().subVectors(rightCheek, leftCheek).normalize();
    const yRaw  = new THREE.Vector3().subVectors(forehead, chin).normalize();
    const zAxis = new THREE.Vector3().crossVectors(xAxis, yRaw).normalize();
    const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();

    const rotMatrix  = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(rotMatrix);

    return { xAxis, yAxis, zAxis, quaternion };
}

// ---------------------------------------------------------------------------
// Hole-punch shader snippets (injected via onBeforeCompile)
// ---------------------------------------------------------------------------
// uLCorner / uRCorner: mouth-corner positions in model-local XY space (set each frame).
// Gaussian falloff (radius uSmileR) pushes nearby vertices forward (+Z, toward camera),
// giving the impression of cheek/fabric bulging as the face smiles underneath the mask.
const VERT_DECL  = `varying vec3 vLocalPos;\nuniform float uSmile;\nuniform vec2 uLCorner;\nuniform vec2 uRCorner;\nuniform float uSmileR;\n`;
const VERT_HOOK  = `#include <begin_vertex>`;
const VERT_PATCH = `vLocalPos = position;\n#include <begin_vertex>\nvec2 _p = position.xy;\nfloat _lW = exp(-dot(_p - uLCorner, _p - uLCorner) / (uSmileR * uSmileR));\nfloat _rW = exp(-dot(_p - uRCorner, _p - uRCorner) / (uSmileR * uSmileR));\ntransformed.z += uSmile * 0.06 * max(_lW, _rW);\n`;

const FRAG_DECL = `
    varying vec3  vLocalPos;
    uniform vec2  uLEyeCenter;
    uniform vec2  uREyeCenter;
    uniform vec2  uMouthCenter;
    uniform float uEyeRx;
    uniform float uLEyeRy;
    uniform float uREyeRy;
    uniform float uMouthRx;
    uniform float uMouthRy;
`;

const FRAG_HOLES = `
    {
        vec2 p  = vLocalPos.xy;
        vec2 dL = (p - uLEyeCenter) / vec2(uEyeRx, uLEyeRy);
        vec2 dR = (p - uREyeCenter) / vec2(uEyeRx, uREyeRy);
        vec2 dM = (p - uMouthCenter) / vec2(uMouthRx, uMouthRy);
        if (dot(dL, dL) < 1.0 || dot(dR, dR) < 1.0 || dot(dM, dM) < 1.0) discard;
    }
`;

// ---------------------------------------------------------------------------
// Scene init
// ---------------------------------------------------------------------------
async function initScene(canvas, glbUrl) {
    const W = canvas.width, H = canvas.height;

    const THREE = await import("three");
    const { GLTFLoader }     = await import("three/addons/loaders/GLTFLoader.js");
    const { MeshoptDecoder } = await import("three/addons/libs/meshopt_decoder.module.js");
    await MeshoptDecoder.ready;

    const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: false, stencil: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(W, H, false);
    renderer.outputColorSpace     = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    renderer.localClippingEnabled = true;
    renderer.autoClearStencil     = true;

    const camera = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -500, 500);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);

    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.8));
    const front = new THREE.DirectionalLight(0xffffff, 3.5); front.position.set(0, 0.4, 1); scene.add(front);
    const rim   = new THREE.DirectionalLight(0xaaccff, 1.2); rim.position.set(-1, 1, 0.5); scene.add(rim);
    const fill  = new THREE.DirectionalLight(0xffffff, 0.6); fill.position.set(0, -1, 0.5); scene.add(fill);

    // ── Face-oval stencil mesh ───────────────────────────────────────────────
    const n        = FACE_OVAL.length;
    const ovalBuf  = new Float32Array((n + 1) * 3);
    const ovalGeom = new THREE.BufferGeometry();
    ovalGeom.setAttribute("position", new THREE.BufferAttribute(ovalBuf, 3));
    ovalGeom.setIndex(new THREE.BufferAttribute(buildOvalIndices(n), 1));

    const stencilMat  = new THREE.MeshBasicMaterial({
        colorWrite: false, depthWrite: false,
        stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilRef: 1,
        stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
        side: THREE.DoubleSide,
    });
    const stencilMesh = new THREE.Mesh(ovalGeom, stencilMat);
    stencilMesh.renderOrder   = 0;
    stencilMesh.position.z    = -0.5;
    stencilMesh.frustumCulled = false;
    scene.add(stencilMesh);

    // ── Shared hole uniforms ─────────────────────────────────────────────────
    const holeUniforms = {
        uLEyeCenter:  { value: new THREE.Vector2(0, 0) },
        uREyeCenter:  { value: new THREE.Vector2(0, 0) },
        uMouthCenter: { value: new THREE.Vector2(0, 0) },
        uEyeRx:       { value: 0.02 },
        uLEyeRy:      { value: 0.013 },
        uREyeRy:      { value: 0.013 },
        uMouthRx:  { value: 0.025 },
        uMouthRy:  { value: 0.013 },
        uSmile:    { value: 0.0 },
        uLCorner:  { value: new THREE.Vector2(0, 0) },
        uRCorner:  { value: new THREE.Vector2(0, 0) },
        uSmileR:   { value: 0.18 },
    };

    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const gltf  = await loader.loadAsync(glbUrl);
    const model = gltf.scene;

    model.traverse((node) => {
        if (!node.isMesh) return;
        node.frustumCulled = false;
        const mats = Array.isArray(node.material) ? node.material : [node.material];
        mats.forEach((mat) => {
            mat.transparent  = true;
            mat.side         = THREE.DoubleSide;
            mat.stencilWrite = false;
            mat.stencilFunc  = THREE.EqualStencilFunc;
            mat.stencilRef   = 1;
            mat.stencilFail  = THREE.KeepStencilOp;
            mat.stencilZFail = THREE.KeepStencilOp;
            mat.stencilZPass = THREE.KeepStencilOp;
            mat.onBeforeCompile = (shader) => {
                Object.assign(shader.uniforms, holeUniforms);
                shader.vertexShader   = VERT_DECL + shader.vertexShader.replace(VERT_HOOK, VERT_PATCH);
                shader.fragmentShader = FRAG_DECL + shader.fragmentShader.replace(
                    "#include <dithering_fragment>",
                    FRAG_HOLES + "#include <dithering_fragment>",
                );
            };
            mat.needsUpdate = true;
        });
    });

    // Centre model on its bbox so pivot origin = bbox centre
    const bbox   = new THREE.Box3().setFromObject(model);
    const center = bbox.getCenter(new THREE.Vector3());
    const size   = bbox.getSize(new THREE.Vector3());
    model.position.sub(center);

    const pivot = new THREE.Group();
    pivot.add(model);
    scene.add(pivot);

    return { THREE, renderer, scene, camera, pivot, ovalGeom, holeUniforms, bboxCenter: center, refWidth: size.x, W, H };
}

// ---------------------------------------------------------------------------
// Per-frame update
// ---------------------------------------------------------------------------
function updateFrame(state, landmarks, adjust) {
    const { THREE, renderer, scene, camera, pivot, ovalGeom, holeUniforms, bboxCenter, refWidth, W, H } = state;

    updateOvalGeometry(ovalGeom, landmarks, W, H);

    const get = (i) => lmToWorld(landmarks[i], W, H, THREE);

    const { xAxis, yAxis, zAxis, quaternion } = buildFaceBasis(landmarks, W, H, THREE);

    const forehead   = get(LM.FOREHEAD);
    const chin       = get(LM.CHIN);
    const leftCheek  = get(LM.LEFT_CHEEK);
    const rightCheek = get(LM.RIGHT_CHEEK);
    const leftEar    = get(LM.LEFT_EAR);
    const rightEar   = get(LM.RIGHT_EAR);

    const lIris        = get(LM.L_IRIS);
    const rIris        = get(LM.R_IRIS);
    const mouthTop     = get(LM.MOUTH_TOP);
    const mouthBot     = get(LM.MOUTH_BOT);
    const lMouthCorner = get(LM.L_MOUTH_CORNER);
    const rMouthCorner = get(LM.R_MOUTH_CORNER);
    const lEyeTop    = get(LM.L_EYE_TOP);
    const lEyeBot    = get(LM.L_EYE_BOT);
    const rEyeTop    = get(LM.R_EYE_TOP);
    const rEyeBot    = get(LM.R_EYE_BOT);

    const faceWidth  = leftCheek.distanceTo(rightCheek);
    const faceHeight = forehead.distanceTo(chin);

    const scale  = (faceWidth / (refWidth || 1)) * adjust.scale;
    const scaleX = adjust.scaleX ?? 1.0;
    const anchor = new THREE.Vector3().addVectors(forehead, chin).multiplyScalar(0.5);
    anchor.addScaledVector(xAxis, faceWidth  * adjust.offsetX);
    anchor.addScaledVector(yAxis, faceHeight * adjust.offsetY);
    anchor.addScaledVector(zAxis, faceWidth  * adjust.offsetZ);

    // ── Hole centres in model-local (vertex) space ───────────────────────────
    // position_vertex = bboxCenter + Q_inv * (world - anchor) / [scale*scaleX, scale, scale]
    const invQ    = quaternion.clone().invert();
    const toLocal = (wp) => {
        const v = wp.clone().sub(anchor).applyQuaternion(invQ);
        v.x /= scaleX;
        return v.divideScalar(scale).add(bboxCenter);
    };

    const lIrisL   = toLocal(lIris);
    const rIrisL   = toLocal(rIris);
    const mouthMid = new THREE.Vector3().addVectors(mouthTop, mouthBot).multiplyScalar(0.5);
    const mouthL   = toLocal(mouthMid);

    // ── Radii ────────────────────────────────────────────────────────────────
    // eyeW/eyeH are independent so width and height can be tuned separately
    const eyeDist   = lIrisL.distanceTo(rIrisL);
    const eyeRx     = eyeDist * 0.50 * adjust.eyeW;
    const baseEyeRy = eyeDist * 0.50 * 0.65 * adjust.eyeH;  // independent of width

    // Eye openness: eyelid gap normalised against a fully-open reference
    // eyeBlinkMin controls how small the hole gets when fully closed (0 = fully shut, 1 = no change)
    const refEyeH    = faceHeight * 0.048;
    const lOpenRatio = THREE.MathUtils.clamp(lEyeTop.distanceTo(lEyeBot) / refEyeH, adjust.eyeBlinkMin, 1.0);
    const rOpenRatio = THREE.MathUtils.clamp(rEyeTop.distanceTo(rEyeBot) / refEyeH, adjust.eyeBlinkMin, 1.0);

    // mouthW/mouthH are independent; mouthRate sets how much fully opening the mouth expands height
    const mouthOpenRatio = THREE.MathUtils.clamp(
        mouthTop.distanceTo(mouthBot) / (faceHeight * 0.065), 0.0, 1.0,
    );
    const mouthRx      = eyeDist * 0.65 * adjust.mouthW;
    const mouthBaseRy  = eyeDist * 0.50 * 0.65 * 0.55 * adjust.mouthH;
    const mouthMaxRy   = eyeDist * 0.50 * 0.65 * adjust.mouthRate * adjust.mouthH;
    const mouthRy      = THREE.MathUtils.lerp(mouthBaseRy, mouthMaxRy, mouthOpenRatio);

    holeUniforms.uLEyeCenter.value.set(lIrisL.x, lIrisL.y);
    holeUniforms.uREyeCenter.value.set(rIrisL.x, rIrisL.y);
    holeUniforms.uMouthCenter.value.set(mouthL.x + adjust.mouthOffsetX, mouthL.y + adjust.mouthOffsetY);
    holeUniforms.uEyeRx.value   = eyeRx;
    holeUniforms.uLEyeRy.value  = baseEyeRy * lOpenRatio;
    holeUniforms.uREyeRy.value  = baseEyeRy * rOpenRatio;
    holeUniforms.uMouthRx.value = mouthRx;
    holeUniforms.uMouthRy.value = mouthRy;

    // ── Smile morph: project mouth corners into model-local space ────────────
    // Neutral corner spread ≈ 38% of faceWidth; broad smile ≈ 52%
    const cornerSpread = lMouthCorner.distanceTo(rMouthCorner) / faceWidth;
    const smileRatio   = THREE.MathUtils.clamp((cornerSpread - 0.38) / 0.14, 0, 1);
    const lCornerL     = toLocal(lMouthCorner);
    const rCornerL     = toLocal(rMouthCorner);

    holeUniforms.uSmile.value   = smileRatio;
    holeUniforms.uLCorner.value.set(lCornerL.x, lCornerL.y);
    holeUniforms.uRCorner.value.set(rCornerL.x, rCornerL.y);

    // ── Clip planes (all slider-controlled, all in face-local units) ────────────
    // Yaw: rightEar.z > leftEar.z → turning right; opposite → turning left.
    const yaw             = rightEar.z - leftEar.z;
    const YAW_START = 5, YAW_FULL = 25;
    const rightTurnFactor = THREE.MathUtils.clamp(( yaw - YAW_START) / (YAW_FULL - YAW_START), 0, 1);
    const leftTurnFactor  = THREE.MathUtils.clamp((-yaw - YAW_START) / (YAW_FULL - YAW_START), 0, 1);

    // When turning right reduce BackL → 0.30; when turning left reduce BackR → 0.30.
    const dynBackL = THREE.MathUtils.lerp(adjust.clipBackL, 0.30, rightTurnFactor);
    const dynBackR = THREE.MathUtils.lerp(adjust.clipBackR, 0.30, leftTurnFactor);

    // BackL : diagonal plane — normal aims front-right, clips the back-LEFT corner
    // BackR : diagonal plane — normal aims front-left, clips the back-RIGHT corner
    const backLNormal = new THREE.Vector3().addScaledVector(zAxis, 1).addScaledVector(xAxis,  0.7).normalize();
    const backRNormal = new THREE.Vector3().addScaledVector(zAxis, 1).addScaledVector(xAxis, -0.7).normalize();
    const backLPlane  = new THREE.Plane().setFromNormalAndCoplanarPoint(
        backLNormal,
        anchor.clone().addScaledVector(zAxis, -dynBackL * faceWidth),
    );
    const backRPlane  = new THREE.Plane().setFromNormalAndCoplanarPoint(
        backRNormal,
        anchor.clone().addScaledVector(zAxis, -dynBackR * faceWidth),
    );
    const topPlane    = new THREE.Plane().setFromNormalAndCoplanarPoint(
        yAxis.clone().negate(),
        forehead.clone().addScaledVector(yAxis, adjust.clipTop * faceHeight),
    );
    const bottomPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(
        yAxis.clone(),
        chin.clone().addScaledVector(yAxis, -adjust.clipBottom * faceHeight),
    );
    const leftPlane   = new THREE.Plane().setFromNormalAndCoplanarPoint(
        xAxis.clone(),
        leftCheek.clone().addScaledVector(xAxis, -adjust.clipLeft * faceWidth),
    );
    const rightPlane  = new THREE.Plane().setFromNormalAndCoplanarPoint(
        xAxis.clone().negate(),
        rightCheek.clone().addScaledVector(xAxis, adjust.clipRight * faceWidth),
    );

    pivot.traverse((node) => {
        if (node.isMesh) node.material.clippingPlanes = [backLPlane, backRPlane, topPlane, bottomPlane, leftPlane, rightPlane];
    });

    pivot.position.copy(anchor);
    pivot.quaternion.copy(quaternion);
    pivot.scale.set(scale * scaleX, scale, scale);

    renderer.render(scene, camera);
}

// ---------------------------------------------------------------------------
// Slider config
// ---------------------------------------------------------------------------
const ADJUST_DEFAULTS = {
    scale: 1.45, scaleX: 0.90, offsetX: 0.0, offsetY: 0.19, offsetZ: -0.30,
    eyeW: 0.10, eyeH: 0.10, eyeBlinkMin: 0.00,
    mouthW: 1.98, mouthH: 2.48, mouthRate: 0.75,
    mouthOffsetX: 0.0, mouthOffsetY: -0.384,
    lipstick: 0.10,
    // Clip planes — multiples of faceWidth (Back/Left/Right) or faceHeight (Top/Bottom)
    // Higher value = plane further out = less clipping
    clipBackL:  1.50,
    clipBackR:  1.50,
    clipTop:    0.50,
    clipBottom: 0.50,
    clipLeft:   0.50,
    clipRight:  0.50,
};

const SLIDER_GROUPS = [
    {
        title: "Mouth Position",
        cols: "grid-cols-2",
        sliders: [
            { key: "mouthOffsetX", label: "Mouth Pos X", min: -0.1, max: 0.1, step: 0.001, format: (v) => v.toFixed(3) },
            { key: "mouthOffsetY", label: "Mouth Pos Y", min: -0.5, max: 0.5, step: 0.001, format: (v) => v.toFixed(3) },
        ],
    },
    {
        title: "Mouth Size",
        cols: "grid-cols-3",
        sliders: [
            { key: "mouthW",    label: "Mouth Width",  min: 0.1, max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "mouthH",    label: "Mouth Height", min: 0.1, max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "mouthRate", label: "Mouth Rate",   min: 0.5, max: 6.0, step: 0.05, format: (v) => v.toFixed(2) },
        ],
    },
    {
        title: "Transform",
        cols: "grid-cols-5",
        sliders: [
            { key: "scale",   label: "Scale",    min: 0.3,  max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "scaleX",  label: "Width",    min: 0.3,  max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "offsetX", label: "Offset X", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "offsetY", label: "Offset Y", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "offsetZ", label: "Offset Z", min: -1.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
        ],
    },
    {
        title: "Clipping",
        cols: "grid-cols-5",
        sliders: [
            { key: "clipBackL",  label: "Back L", min: 0.0, max: 2.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "clipBackR",  label: "Back R", min: 0.0, max: 2.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "clipTop",    label: "Top",    min: 0.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "clipBottom", label: "Bottom", min: 0.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "clipLeft",   label: "Left",   min: 0.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "clipRight",  label: "Right",  min: 0.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
        ],
    },
    {
        title: "Holes",
        cols: "grid-cols-3",
        sliders: [
            { key: "eyeW",       label: "Eye Width",    min: 0.1, max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "eyeH",       label: "Eye Height",   min: 0.1, max: 3.0, step: 0.01, format: (v) => v.toFixed(2) },
            { key: "eyeBlinkMin",label: "Blink Min",    min: 0.0, max: 1.0, step: 0.01, format: (v) => v.toFixed(2) },
        ],
    },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------
export default function CatWomenFilter() {
    const videoRef     = useRef(null);
    const canvasRef    = useRef(null);
    const overlayRef   = useRef(null);
    const lipCanvasRef = useRef(null);
    const stateRef     = useRef(null);
    const adjustRef    = useRef({ ...ADJUST_DEFAULTS });
    const [adjust, setAdjust] = useState({ ...ADJUST_DEFAULTS });
    const [phase,  setPhase]  = useState("init");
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
                canvasRef.current.width  = W;
                canvasRef.current.height = H;
                overlayRef.current.width  = W;
                overlayRef.current.height = H;

                const lipCanvas = document.createElement("canvas");
                lipCanvas.width = W; lipCanvas.height = H;
                lipCanvasRef.current = lipCanvas;

                stateRef.current = await initScene(canvasRef.current, "/assets/balaclava-processed.glb");
                if (!active) return;
                setPhase("ready");

                const mp = await import("@mediapipe/face_mesh");
                faceMesh = new mp.FaceMesh({
                    locateFile: (f) => `https://cdn.jsdelivr.net/npm/@mediapipe/face_mesh@0.4/${f}`,
                });
                faceMesh.setOptions({
                    maxNumFaces:            1,
                    refineLandmarks:        true,   // required for iris (468/473)
                    minDetectionConfidence: 0.7,
                    minTrackingConfidence:  0.7,
                });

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
                    const overlayCtx = overlayRef.current?.getContext("2d");
                    if (overlayCtx) overlayCtx.clearRect(0, 0, W, H);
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
                        if (overlayCtx && lipCanvasRef.current) {
                            drawLipstick(overlayCtx, lipCanvasRef.current, landmarks, W, H, adjustRef.current.lipstick);
                        }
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
                Balaclava Filter
            </h1>

            <div className="relative overflow-hidden rounded-[2rem] border border-white/10 shadow-2xl bg-black">
                <video ref={videoRef} playsInline muted className="scale-x-[-1] w-[720px] block" />
                <canvas ref={canvasRef} className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none" />
                <canvas ref={overlayRef} className="absolute inset-0 scale-x-[-1] w-full h-full pointer-events-none" />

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
                <div className="flex flex-col gap-3 w-[720px]">
                    {SLIDER_GROUPS.map(({ title, cols, sliders }) => (
                        <div key={title} className="bg-white/[0.04] border border-white/[0.07] rounded-2xl p-6 backdrop-blur-sm">
                            <div className="flex items-center justify-between mb-5">
                                <h2 className="text-white/60 text-[11px] font-semibold tracking-[0.18em] uppercase">{title}</h2>
                                {title === "Transform" && (
                                    <button
                                        onClick={resetAdjust}
                                        className="text-white/30 hover:text-white/60 text-[11px] tracking-[0.15em] uppercase border border-white/10 hover:border-white/25 px-3 py-1.5 rounded-full transition-all duration-200"
                                    >
                                        Reset all
                                    </button>
                                )}
                            </div>
                            <div className={`grid ${cols} gap-5`}>
                                {sliders.map(({ key, label, min, max, step, format }) => {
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
                    ))}
                </div>
            )}

            <p className="text-white/25 text-xs">
                {phase === "ready"
                    ? "Holes track irises & lips · blink to close · open mouth to stretch"
                    : "Initialising MediaPipe & Three.js…"}
            </p>
        </div>
    );
}
