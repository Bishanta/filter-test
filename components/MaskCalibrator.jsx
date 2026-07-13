"use client";
import { useEffect, useRef, useState, useCallback } from "react";

const W = 580;
const H = 620;

// ── Sutherland-Hodgman triangle clipper (stride-aware — preserves UVs) ───────
function planeDist(v, p) { return p.nx*v[0]+p.ny*v[1]+p.nz*v[2]+p.d; }
function planeFromThree(tp) { return { nx:tp.normal.x, ny:tp.normal.y, nz:tp.normal.z, d:tp.constant }; }
function interpV(a, b, t) {
    const r = new Array(a.length);
    for (let i = 0; i < a.length; i++) r[i] = a[i] + (b[i]-a[i])*t;
    return r;
}
function clipTrisByPlane(tris, plane, stride) {
    const triStride = stride * 3;
    const out = [];
    for (let i = 0; i < tris.length; i += triStride) {
        const a = Array.from(tris.slice(i,          i+stride));
        const b = Array.from(tris.slice(i+stride,   i+stride*2));
        const c = Array.from(tris.slice(i+stride*2, i+stride*3));
        const da=planeDist(a,plane), db=planeDist(b,plane), dc=planeDist(c,plane);
        const cnt=(da>=0?1:0)+(db>=0?1:0)+(dc>=0?1:0);
        if (cnt===3) { out.push(...a,...b,...c); }
        else if (cnt===1) {
            const [p,q,r]=da>=0?[a,b,c]:db>=0?[b,c,a]:[c,a,b];
            const dp=planeDist(p,plane),dq=planeDist(q,plane),dr=planeDist(r,plane);
            out.push(...p,...interpV(p,q,dp/(dp-dq)),...interpV(p,r,dp/(dp-dr)));
        } else if (cnt===2) {
            const [p,q,r]=da<0?[a,b,c]:db<0?[b,c,a]:[c,a,b];
            const dp=planeDist(p,plane),dq=planeDist(q,plane),dr=planeDist(r,plane);
            const qp=interpV(q,p,dq/(dq-dp)), rp=interpV(r,p,dr/(dr-dp));
            out.push(...q,...r,...qp,...r,...rp,...qp);
        }
    }
    return out;
}

function rebuildDisplayGeo(data, THREE) {
    const { origVerts, stride, faceCount, deletedFaces } = data;
    const triStride = stride * 3;
    const hasUv = stride >= 5;
    const outPos = [], outUv = [];
    for (let f = 0; f < faceCount; f++) {
        if (deletedFaces.has(f)) continue;
        const base = f * triStride;
        for (let v = 0; v < 3; v++) {
            const vi = base + v * stride;
            outPos.push(origVerts[vi], origVerts[vi+1], origVerts[vi+2]);
            if (hasUv) outUv.push(origVerts[vi+3], origVerts[vi+4]);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(outPos), 3));
    if (hasUv && outUv.length) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(outUv), 2));
    geo.computeVertexNormals();
    data.mesh.geometry.dispose();
    data.mesh.geometry = geo;
}

function paintFaces(meshDatas, hitPoint, brushRadius, isErase) {
    const r2 = brushRadius * brushRadius;
    let changed = false;
    for (const data of meshDatas) {
        const { origVerts, stride, faceCount } = data;
        const m = data.mesh.matrixWorld.elements;
        const triStride = stride * 3;
        for (let f = 0; f < faceCount; f++) {
            const base = f * triStride;
            const lx = (origVerts[base] + origVerts[base+stride]   + origVerts[base+stride*2])   / 3;
            const ly = (origVerts[base+1] + origVerts[base+stride+1] + origVerts[base+stride*2+1]) / 3;
            const lz = (origVerts[base+2] + origVerts[base+stride+2] + origVerts[base+stride*2+2]) / 3;
            const wx=m[0]*lx+m[4]*ly+m[8]*lz+m[12];
            const wy=m[1]*lx+m[5]*ly+m[9]*lz+m[13];
            const wz=m[2]*lx+m[6]*ly+m[10]*lz+m[14];
            const dx=wx-hitPoint.x, dy=wy-hitPoint.y, dz=wz-hitPoint.z;
            if (dx*dx+dy*dy+dz*dz < r2) {
                isErase ? data.deletedFaces.add(f) : data.deletedFaces.delete(f);
                changed = true;
            }
        }
    }
    return changed;
}

async function buildAndExport(meshDatas, planes, THREE, GLTFExporter, centeringOffset) {
    const exportScene = new THREE.Scene();
    const undoCentering = new THREE.Matrix4().makeTranslation(
        centeringOffset.x, centeringOffset.y, centeringOffset.z
    );
    for (const data of meshDatas) {
        const { origVerts, stride, faceCount, deletedFaces, material, mesh } = data;
        const triStride = stride * 3;
        const hasUv = stride >= 5;

        let tris = [];
        for (let f = 0; f < faceCount; f++) {
            if (deletedFaces.has(f)) continue;
            const base = f * triStride;
            for (let k = 0; k < triStride; k++) tris.push(origVerts[base+k]);
        }

        for (const p of planes) tris = clipTrisByPlane(tris, planeFromThree(p), stride);
        if (tris.length === 0) continue;

        const outPos = [], outUv = [];
        for (let i = 0; i < tris.length; i += stride) {
            outPos.push(tris[i], tris[i+1], tris[i+2]);
            if (hasUv) outUv.push(tris[i+3], tris[i+4]);
        }

        const geo = new THREE.BufferGeometry();
        geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(outPos), 3));
        if (hasUv && outUv.length) geo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(outUv), 2));
        geo.computeVertexNormals();

        const exportMesh = new THREE.Mesh(geo, material);
        exportMesh.applyMatrix4(new THREE.Matrix4().multiplyMatrices(undoCentering, mesh.matrixWorld));
        exportScene.add(exportMesh);
    }
    return new Promise((resolve, reject) => {
        new GLTFExporter().parse(
            exportScene,
            (d) => resolve(d instanceof ArrayBuffer ? d : new TextEncoder().encode(JSON.stringify(d)).buffer),
            reject,
            { binary: true }
        );
    });
}

const eraseCursor  = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28'%3E%3Ccircle cx='14' cy='14' r='11' stroke='%23ff5555' stroke-width='2' fill='rgba(255,85,85,0.15)'/%3E%3Cline x1='14' y1='8' x2='14' y2='20' stroke='%23ff5555' stroke-width='1.5'/%3E%3Cline x1='8' y1='14' x2='20' y2='14' stroke='%23ff5555' stroke-width='1.5'/%3E%3C/svg%3E") 14 14, crosshair`;
const restoreCursor = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='28' height='28'%3E%3Ccircle cx='14' cy='14' r='11' stroke='%2344ffaa' stroke-width='2' fill='rgba(68,255,170,0.12)'/%3E%3Cline x1='10' y1='14' x2='18' y2='14' stroke='%2344ffaa' stroke-width='1.5'/%3E%3C/svg%3E") 14 14, crosshair`;

// ── File Picker ───────────────────────────────────────────────────────────────
function FilePicker({ onSelect }) {
    const [assets, setAssets] = useState([]);
    const [dragOver, setDragOver] = useState(false);
    const fileInputRef = useRef(null);

    useEffect(() => {
        fetch("/api/list-assets")
            .then(r => r.json())
            .then(d => setAssets(d.files ?? []))
            .catch(() => {});
    }, []);

    const handleFile = (file) => {
        if (!file || !file.name.toLowerCase().endsWith(".glb")) return;
        const url = URL.createObjectURL(file);
        onSelect({ url, name: file.name.replace(/\.glb$/i, ""), isBlob: true });
    };

    const handleDrop = (e) => {
        e.preventDefault();
        setDragOver(false);
        handleFile(e.dataTransfer.files[0]);
    };

    return (
        <div className="flex flex-col items-center gap-8 min-h-screen bg-zinc-950 py-16 px-6">
            <div className="text-center">
                <h1 className="text-white/80 text-lg font-semibold tracking-[0.2em] uppercase mb-2">GLB Mask Editor</h1>
                <p className="text-white/30 text-sm">Pick a GLB file to load into the editor</p>
            </div>

            {/* Drop zone / upload */}
            <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleDrop}
                className={`w-full max-w-md border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all ${
                    dragOver
                        ? "border-indigo-400 bg-indigo-500/10"
                        : "border-white/15 bg-white/[0.02] hover:border-white/30 hover:bg-white/[0.04]"
                }`}
            >
                <div className="text-3xl mb-3">📂</div>
                <p className="text-white/60 text-sm font-medium">Click or drop a .glb file here</p>
                <p className="text-white/25 text-xs mt-1">Loads from your local filesystem</p>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept=".glb"
                    className="hidden"
                    onChange={e => handleFile(e.target.files[0])}
                />
            </div>

            {/* Existing assets */}
            {assets.length > 0 && (
                <div className="w-full max-w-2xl">
                    <p className="text-white/35 text-xs uppercase tracking-widest font-semibold mb-4">
                        Assets in /public/assets/
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {assets.map(f => (
                            <button
                                key={f}
                                onClick={() => onSelect({ url: `/assets/${f}`, name: f.replace(/\.glb$/i, ""), isBlob: false })}
                                className="flex items-center gap-3 px-4 py-3 rounded-xl bg-white/[0.04] border border-white/10 hover:bg-white/[0.08] hover:border-white/20 transition-all text-left group"
                            >
                                <span className="text-xl flex-shrink-0">🧊</span>
                                <span className="text-white/65 text-xs font-medium truncate group-hover:text-white/85">{f}</span>
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

// ── Component ────────────────────────────────────────────────────────────────
export default function MaskCalibrator() {
    const canvasRef    = useRef(null);
    const s            = useRef({});
    const modeRef      = useRef("orbit");
    const brushRRef    = useRef(0.025);
    const isPainting   = useRef(false);
    const lastPaint    = useRef(0);

    const [glbSource,    setGlbSource]    = useState(null); // { url, name, isBlob }
    const [outputName,   setOutputName]   = useState("");
    const [mode,         setMode]         = useState("orbit");
    const [brushRadius,  setBrushRadius]  = useState(0.025);
    const [bbox,         setBbox]         = useState(null);
    const [clips,        setClips]        = useState(null);
    const [loaded,       setLoaded]       = useState(false);
    const [saving,       setSaving]       = useState(false);
    const [toast,        setToast]        = useState(null);
    const [deletedCount, setDeletedCount] = useState(0);

    useEffect(() => { modeRef.current = mode; }, [mode]);
    useEffect(() => { brushRRef.current = brushRadius; }, [brushRadius]);

    useEffect(() => {
        const { controls, brushCursor, brushCursorMat, renderer, scene, camera } = s.current;
        if (!controls) return;
        controls.enabled = mode === "orbit";
        if (brushCursorMat) {
            brushCursorMat.color.set(mode === "restore" ? 0x44ffaa : 0xff5555);
        }
        if (brushCursor && mode === "orbit") {
            brushCursor.visible = false;
            renderer?.render(scene, camera);
        }
    }, [mode]);

    useEffect(() => {
        if (s.current.brushCursor) s.current.brushCursor.scale.setScalar(brushRadius);
    }, [brushRadius]);

    const syncPlanes = (c, b) => {
        const { renderer, scene, camera, THREE } = s.current;
        if (!renderer || !THREE || !b) return;
        const EPS = 0.001;
        const planes = [];
        const dx = b.max.x - b.min.x, dy = b.max.y - b.min.y, dz = b.max.z - b.min.z;
        if (c.bottom > EPS) planes.push(new THREE.Plane(new THREE.Vector3( 0, 1,0), -(b.min.y + c.bottom * dy)));
        if (c.top    > EPS) planes.push(new THREE.Plane(new THREE.Vector3( 0,-1,0),   b.max.y - c.top    * dy));
        if (c.left   > EPS) planes.push(new THREE.Plane(new THREE.Vector3( 1, 0,0), -(b.min.x + c.left   * dx)));
        if (c.right  > EPS) planes.push(new THREE.Plane(new THREE.Vector3(-1, 0,0),   b.max.x - c.right  * dx));
        if (c.back   > EPS) planes.push(new THREE.Plane(new THREE.Vector3( 0, 0,1), -(b.min.z + c.back   * dz)));
        if (c.front  > EPS) planes.push(new THREE.Plane(new THREE.Vector3( 0, 0,-1),  b.max.z - c.front  * dz));
        renderer.clippingPlanes = planes;
        s.current.planes = planes;
        renderer.render(scene, camera);
    };
    useEffect(() => { if (clips && bbox) syncPlanes(clips, bbox); }, [clips, bbox]);

    // ── Three.js init — re-runs when a new GLB is selected ───────────────────
    useEffect(() => {
        if (!glbSource) return;
        let disposed = false;
        let rafId;

        (async () => {
            const THREE              = await import("three");
            const { OrbitControls } = await import("three/addons/controls/OrbitControls.js");
            const { GLTFLoader }    = await import("three/addons/loaders/GLTFLoader.js");
            const { MeshoptDecoder }= await import("three/addons/libs/meshopt_decoder.module.js");
            const { GLTFExporter }  = await import("three/addons/exporters/GLTFExporter.js");
            await MeshoptDecoder.ready;
            if (disposed) return;

            Object.assign(s.current, { THREE, GLTFExporter });

            const canvas   = canvasRef.current;
            const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
            renderer.setPixelRatio(window.devicePixelRatio);
            renderer.setSize(W, H, false);
            renderer.outputColorSpace      = THREE.SRGBColorSpace;
            renderer.localClippingEnabled  = true;
            renderer.setClearColor(0x0f0f0f, 1);
            s.current.renderer = renderer;

            const camera = new THREE.PerspectiveCamera(45, W/H, 0.001, 1000);
            camera.position.set(0, 0, 0.6);
            s.current.camera = camera;

            const scene = new THREE.Scene();
            scene.add(new THREE.AmbientLight(0xffffff, 1.6));
            const key  = new THREE.DirectionalLight(0xffffff, 3.5); key.position.set(0.5,1,1);  scene.add(key);
            const fill = new THREE.DirectionalLight(0x6688ff, 1.2); fill.position.set(-1,-0.5,-0.8); scene.add(fill);
            const rim  = new THREE.DirectionalLight(0xffffff, 0.8); rim.position.set(0,-1,-1);  scene.add(rim);
            s.current.scene = scene;

            const controls = new OrbitControls(camera, canvas);
            controls.enableDamping  = true;
            controls.dampingFactor  = 0.07;
            s.current.controls = controls;

            const raycaster = new THREE.Raycaster();
            s.current.raycaster = raycaster;

            const brushCursorMat  = new THREE.MeshBasicMaterial({ color: 0xff5555, wireframe: true, transparent: true, opacity: 0.8 });
            const brushCursor     = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 20), brushCursorMat);
            brushCursor.visible   = false;
            brushCursor.scale.setScalar(brushRRef.current);
            scene.add(brushCursor);
            s.current.brushCursor    = brushCursor;
            s.current.brushCursorMat = brushCursorMat;

            const loader = new GLTFLoader();
            loader.setMeshoptDecoder(MeshoptDecoder);
            const gltf  = await loader.loadAsync(glbSource.url);
            if (disposed) return;

            const model = gltf.scene;
            const bboxRaw = new THREE.Box3().setFromObject(model);
            const bboxCenter = bboxRaw.getCenter(new THREE.Vector3());
            model.position.sub(bboxCenter);
            scene.add(model);
            model.updateMatrixWorld(true);
            s.current.centeringOffset = bboxCenter.clone();

            const meshDatas = [];
            model.traverse(obj => {
                if (!obj.isMesh) return;
                obj.updateMatrixWorld(true);
                const geo      = obj.geometry.index ? obj.geometry.toNonIndexed() : obj.geometry.clone();
                const posArr   = geo.attributes.position.array;
                const uvArr    = geo.attributes.uv?.array ?? null;
                const vertCount = posArr.length / 3;
                const stride   = uvArr ? 5 : 3;
                const origVerts = new Float32Array(vertCount * stride);
                for (let i = 0; i < vertCount; i++) {
                    origVerts[i*stride+0] = posArr[i*3+0];
                    origVerts[i*stride+1] = posArr[i*3+1];
                    origVerts[i*stride+2] = posArr[i*3+2];
                    if (uvArr) {
                        origVerts[i*stride+3] = uvArr[i*2+0];
                        origVerts[i*stride+4] = uvArr[i*2+1];
                    }
                }
                meshDatas.push({
                    mesh:        obj,
                    origVerts,
                    stride,
                    faceCount:   vertCount / 3,
                    deletedFaces: new Set(),
                    material:    obj.material,
                });
            });
            s.current.meshDatas = meshDatas;
            s.current.planes    = [];

            const centred = new THREE.Box3().setFromObject(model);
            const bboxData = { min: { x:centred.min.x, y:centred.min.y, z:centred.min.z }, max: { x:centred.max.x, y:centred.max.y, z:centred.max.z } };
            const size     = centred.getSize(new THREE.Vector3());
            camera.position.set(0, 0, Math.max(size.x, size.y, size.z) * 1.8);
            controls.target.set(0, 0, 0);
            controls.update();

            setBbox(bboxData);
            setClips({ bottom:0, top:0, left:0, right:0, back:0, front:0 });
            setLoaded(true);
            setDeletedCount(0);

            const animate = () => {
                rafId = requestAnimationFrame(animate);
                controls.update();
                renderer.render(scene, camera);
            };
            animate();
            s.current.rafId = rafId;
        })();

        return () => {
            disposed = true;
            cancelAnimationFrame(rafId ?? s.current.rafId);
            s.current.renderer?.dispose();
            s.current.controls?.dispose();
            // revoke blob URL to free memory
            if (glbSource.isBlob) URL.revokeObjectURL(glbSource.url);
            s.current = {};
            setLoaded(false);
            setBbox(null);
            setClips(null);
            setDeletedCount(0);
        };
    }, [glbSource]);

    // ── Native canvas events ──────────────────────────────────────────────────
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas) return;

        const getHit = (e) => {
            const { raycaster, camera, meshDatas } = s.current;
            if (!raycaster || !meshDatas?.length) return null;
            const rect = canvas.getBoundingClientRect();
            raycaster.setFromCamera({
                x:  ((e.clientX - rect.left) / rect.width)  * 2 - 1,
                y: -((e.clientY - rect.top)  / rect.height) * 2 + 1,
            }, camera);
            const hits = raycaster.intersectObjects(meshDatas.map(d => d.mesh), false);
            return hits[0] ?? null;
        };

        const doPaint = (e) => {
            const now = performance.now();
            if (now - lastPaint.current < 14) return;
            lastPaint.current = now;

            const currentMode = modeRef.current;
            if (currentMode === "orbit") return;

            const hit = getHit(e);
            const { brushCursor, THREE, meshDatas, renderer, scene, camera } = s.current;

            if (!hit) {
                if (brushCursor) { brushCursor.visible = false; renderer?.render(scene, camera); }
                return;
            }

            if (brushCursor) {
                brushCursor.position.copy(hit.point);
                brushCursor.visible = true;
                brushCursor.scale.setScalar(brushRRef.current);
            }

            if (isPainting.current) {
                const changed = paintFaces(meshDatas, hit.point, brushRRef.current, currentMode === "erase");
                if (changed) {
                    for (const data of meshDatas) rebuildDisplayGeo(data, THREE);
                    setDeletedCount(meshDatas.reduce((n, d) => n + d.deletedFaces.size, 0));
                }
            }
        };

        const onDown = (e) => {
            if (modeRef.current === "orbit") return;
            e.preventDefault();
            isPainting.current = true;
            lastPaint.current  = 0;
            doPaint(e);
        };
        const onMove  = (e) => doPaint(e);
        const onUp    = ()  => { isPainting.current = false; };
        const onLeave = ()  => {
            isPainting.current = false;
            const { brushCursor, renderer, scene, camera } = s.current;
            if (brushCursor) { brushCursor.visible = false; renderer?.render(scene, camera); }
        };

        canvas.addEventListener("mousedown",  onDown);
        canvas.addEventListener("mousemove",  onMove);
        canvas.addEventListener("mouseup",    onUp);
        canvas.addEventListener("mouseleave", onLeave);
        return () => {
            canvas.removeEventListener("mousedown",  onDown);
            canvas.removeEventListener("mousemove",  onMove);
            canvas.removeEventListener("mouseup",    onUp);
            canvas.removeEventListener("mouseleave", onLeave);
        };
    }, [glbSource]);

    // ── Actions ───────────────────────────────────────────────────────────────
    const handleSave = async () => {
        const { meshDatas, planes, THREE, GLTFExporter, centeringOffset } = s.current;
        if (!meshDatas?.length) return;
        setSaving(true);
        try {
            const offset = centeringOffset ?? new THREE.Vector3(0, 0, 0);
            const glbBuffer = await buildAndExport(meshDatas, planes ?? [], THREE, GLTFExporter, offset);
            const saveName = (outputName.trim() || "output").replace(/\.glb$/i, "");
            const res = await fetch(`/api/save-mask?name=${encodeURIComponent(saveName)}`, {
                method:  "POST",
                headers: { "Content-Type": "application/octet-stream" },
                body:    glbBuffer,
            });
            if (!res.ok) throw new Error(await res.text());
            const { file } = await res.json();
            setToast(`Saved → /assets/${file}`);
        } catch (e) {
            setToast("Error: " + e.message);
        } finally {
            setSaving(false);
            setTimeout(() => setToast(null), 5000);
        }
    };

    const handleDownload = async () => {
        const { meshDatas, planes, THREE, GLTFExporter, centeringOffset } = s.current;
        if (!meshDatas?.length) return;
        setSaving(true);
        try {
            const offset = centeringOffset ?? new THREE.Vector3(0, 0, 0);
            const glbBuffer = await buildAndExport(meshDatas, planes ?? [], THREE, GLTFExporter, offset);
            const saveName = (outputName.trim() || "output").replace(/\.glb$/i, "") + ".glb";
            const blob = new Blob([glbBuffer], { type: "model/gltf-binary" });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(blob);
            a.download = saveName;
            a.click();
            URL.revokeObjectURL(a.href);
            setToast(`Downloaded ${saveName}`);
        } catch (e) {
            setToast("Error: " + e.message);
        } finally {
            setSaving(false);
            setTimeout(() => setToast(null), 4000);
        }
    };

    const resetErases = () => {
        const { meshDatas, THREE, renderer, scene, camera } = s.current;
        if (!meshDatas) return;
        for (const d of meshDatas) { d.deletedFaces.clear(); rebuildDisplayGeo(d, THREE); }
        setDeletedCount(0);
        renderer?.render(scene, camera);
    };

    const SLIDERS = [
        { key:"bottom", label:"Bottom", color:"#60a5fa" },
        { key:"top",    label:"Top",    color:"#34d399" },
        { key:"left",   label:"Left",   color:"#f472b6" },
        { key:"right",  label:"Right",  color:"#fb923c" },
        { key:"back",   label:"Back",   color:"#a78bfa" },
        { key:"front",  label:"Front",  color:"#fde68a" },
    ];

    const cursor = mode === "erase" ? eraseCursor : mode === "restore" ? restoreCursor : "grab";

    // Show file picker when no GLB is loaded
    if (!glbSource) {
        return <FilePicker onSelect={(src) => { setGlbSource(src); setOutputName(src.name + "-modified"); }} />;
    }

    return (
        <div className="flex flex-col items-center gap-5 min-h-screen bg-zinc-950 py-8 px-4">
            {/* Header with file info + change button */}
            <div className="flex items-center gap-4">
                <div className="text-center">
                    <h1 className="text-white/70 text-sm font-semibold tracking-[0.25em] uppercase">Mask Editor</h1>
                    <p className="text-white/30 text-xs mt-0.5 font-mono">{glbSource.name}.glb</p>
                </div>
                <button
                    onClick={() => setGlbSource(null)}
                    className="px-3 py-1.5 rounded-lg text-[11px] text-white/40 border border-white/10 hover:text-white/65 hover:border-white/20 transition-colors"
                >
                    ← Change file
                </button>
            </div>

            <p className="text-white/30 text-xs max-w-lg text-center">
                Orbit to inspect · Switch to Erase and drag to remove faces · Restore to undo brush strokes · Clip sliders trim globally · Save writes to /public/assets/
            </p>

            {/* Mode toolbar */}
            <div className="flex gap-1 bg-white/[0.04] p-1 rounded-xl border border-white/10">
                {[
                    { id:"orbit",   label:"Orbit",   desc:"Rotate / zoom" },
                    { id:"erase",   label:"Erase",   desc:"Brush remove faces" },
                    { id:"restore", label:"Restore", desc:"Brush un-erase faces" },
                ].map(({ id, label, desc }) => (
                    <button
                        key={id}
                        title={desc}
                        onClick={() => setMode(id)}
                        className={`px-4 py-2 rounded-lg text-xs font-semibold transition-all ${
                            mode === id
                                ? id === "erase"   ? "bg-red-500/20 text-red-300 shadow"
                                : id === "restore" ? "bg-emerald-500/20 text-emerald-300 shadow"
                                : "bg-white/15 text-white shadow"
                                : "text-white/35 hover:text-white/55"
                        }`}
                    >
                        {id === "orbit" ? "⊙" : id === "erase" ? "◉" : "◎"} {label}
                    </button>
                ))}
            </div>

            {mode !== "orbit" && (
                <div className="flex items-center gap-4 px-5 py-2.5 bg-white/[0.04] rounded-2xl border border-white/10">
                    <span className="text-white/45 text-xs font-medium">Brush size</span>
                    <input
                        type="range" min="0.004" max="0.08" step="0.001"
                        value={brushRadius}
                        onChange={e => setBrushRadius(parseFloat(e.target.value))}
                        className="w-40"
                        style={{ accentColor: mode === "erase" ? "#f87171" : "#34d399" }}
                    />
                    <span className="text-white/30 text-[10px] font-mono w-10">{Math.round(brushRadius*1000)}u</span>
                    {deletedCount > 0 && (
                        <>
                            <div className="w-px h-4 bg-white/10" />
                            <span className="text-white/25 text-[10px]">{deletedCount.toLocaleString()} faces removed</span>
                        </>
                    )}
                </div>
            )}

            <div className="flex gap-6 w-full max-w-[980px]">
                {/* Canvas */}
                <div
                    className="relative rounded-2xl overflow-hidden border border-white/10 shadow-2xl flex-shrink-0"
                    style={{ width: W, height: H, cursor }}
                >
                    <canvas ref={canvasRef} width={W} height={H} className="block w-full h-full" />
                    {!loaded && (
                        <div className="absolute inset-0 flex items-center justify-center bg-zinc-950/80 text-white/40 text-sm">
                            Loading model…
                        </div>
                    )}
                    {loaded && mode !== "orbit" && (
                        <div className="absolute top-3 left-3 pointer-events-none">
                            <div className={`px-3 py-1.5 rounded-full text-[11px] font-semibold border ${
                                mode === "erase"
                                    ? "bg-red-500/15 border-red-500/30 text-red-300"
                                    : "bg-emerald-500/15 border-emerald-500/30 text-emerald-300"
                            }`}>
                                {mode === "erase" ? "◉ Erase — drag to remove" : "◎ Restore — drag to un-erase"}
                            </div>
                        </div>
                    )}
                </div>

                {/* Right panel */}
                <div className="flex flex-col gap-3 flex-1 min-w-[180px]">

                    {/* Output filename */}
                    <div>
                        <p className="text-white/40 text-[11px] uppercase tracking-widest font-semibold mb-2">Output filename</p>
                        <div className="flex items-center gap-1 bg-white/[0.04] border border-white/10 rounded-lg px-3 py-2">
                            <input
                                type="text"
                                value={outputName}
                                onChange={e => setOutputName(e.target.value)}
                                className="bg-transparent text-white/75 text-xs font-mono flex-1 outline-none placeholder:text-white/20"
                                placeholder="output-name"
                            />
                            <span className="text-white/25 text-[10px] font-mono flex-shrink-0">.glb</span>
                        </div>
                    </div>

                    {/* Clip planes */}
                    <p className="text-white/40 text-[11px] uppercase tracking-widest font-semibold mt-1">Clip Planes</p>
                    {SLIDERS.map(({ key, color, label }) => (
                        <div key={key}>
                            <div className="flex justify-between mb-1">
                                <span className="text-xs font-medium" style={{ color }}>{label}</span>
                                <span className="text-[10px] text-white/25 font-mono">
                                    {clips ? Math.round(clips[key]*100) : 0}%
                                </span>
                            </div>
                            <input
                                type="range" min="0" max="1" step="0.004"
                                value={clips?.[key] ?? 0}
                                onChange={e => setClips(prev => ({ ...prev, [key]: parseFloat(e.target.value) }))}
                                disabled={!loaded}
                                className="w-full h-1 cursor-pointer disabled:opacity-30"
                                style={{ accentColor: color }}
                            />
                        </div>
                    ))}

                    <div className="mt-1 flex flex-col gap-2">
                        {/* Save to server */}
                        <button
                            onClick={handleSave}
                            disabled={!loaded || saving}
                            className="px-4 py-2.5 rounded-xl text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                            {saving ? "Exporting…" : "Save to /assets/"}
                        </button>
                        {/* Download */}
                        <button
                            onClick={handleDownload}
                            disabled={!loaded || saving}
                            className="px-4 py-2.5 rounded-xl text-sm font-semibold text-white/70 bg-white/[0.06] border border-white/10 hover:bg-white/[0.1] disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                            Download .glb
                        </button>
                        <div className="flex gap-2">
                            <button
                                onClick={() => setClips({ bottom:0, top:0, left:0, right:0, back:0, front:0 })}
                                disabled={!loaded}
                                className="flex-1 py-1.5 rounded-lg text-[11px] text-white/35 border border-white/10 hover:text-white/55 transition-colors disabled:opacity-25"
                            >
                                Reset clips
                            </button>
                            <button
                                onClick={resetErases}
                                disabled={!loaded || deletedCount === 0}
                                className="flex-1 py-1.5 rounded-lg text-[11px] text-white/35 border border-white/10 hover:text-white/55 transition-colors disabled:opacity-25"
                            >
                                Restore all
                            </button>
                        </div>
                    </div>

                    {toast && (
                        <div className={`mt-1 px-3 py-2 rounded-xl border text-xs break-all ${
                            toast.startsWith("Error")
                                ? "bg-red-500/10 border-red-500/20 text-red-300"
                                : "bg-white/5 border-white/10 text-white/55"
                        }`}>
                            {toast}
                        </div>
                    )}

                    <div className="mt-3 p-3 rounded-xl bg-white/[0.025] border border-white/[0.06] text-[10px] text-white/25 leading-5 space-y-0.5">
                        <p className="text-white/35 font-semibold mb-1.5">How to use</p>
                        <p><span className="text-white/40">⊙ Orbit</span> — drag rotates, scroll zooms</p>
                        <p><span className="text-red-400">◉ Erase</span> — drag brush removes faces</p>
                        <p><span className="text-emerald-400">◎ Restore</span> — drag brush un-erases faces</p>
                        <p className="pt-1">Clip sliders apply globally. Save writes to /public/assets/ on the server.</p>
                    </div>
                </div>
            </div>
        </div>
    );
}
