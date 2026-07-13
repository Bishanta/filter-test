/**
 * Trim the back of skull and bottom (neck) from balaclava-processed.glb.
 *
 * After flattening the 90° X node rotation, world axes are:
 *   world X  → left / right
 *   world Y  → up / down  (crown at +Y, chin/neck at −Y)
 *   world Z  → front / back  (face opening at +Z, back of skull at −Z)
 *
 * Strategy:
 *  1. Flatten node rotation into vertex positions.
 *  2. Remove triangles whose centroid world-Z < -Z_BACK_CLIP  (back of skull).
 *  3. Remove triangles whose centroid world-Y < Y_BOTTOM_CLIP (below chin).
 *  4. Compact orphaned vertices and save.
 */

import { NodeIO } from "@gltf-transform/core";
import { KHRTextureTransform } from "@gltf-transform/extensions";
import { readFileSync, writeFileSync } from "fs";

const IN     = "public/assets/balaclava-processed-backup.glb";
const OUT    = "public/assets/balaclava-processed.glb";

// Clip back of skull: keep world-Z >= -Z_BACK_CLIP.
// Face opening is at POSITIVE world-Z; back of skull is at NEGATIVE world-Z.
// 0.095 matches the user-tested slider value.
const Z_BACK_CLIP = 0.095;

// ── Load ─────────────────────────────────────────────────────────────────────
const io  = new NodeIO().registerExtensions([KHRTextureTransform]);
const doc = await io.read(IN);
writeFileSync("public/assets/balaclava-processed-backup.glb", readFileSync(IN));

// ── Flatten node rotation into vertex data ────────────────────────────────────
// Quaternion [x=0.7071, y=0, z=0, w=0.7071] = 90° around X
// Rotation matrix:  X'= X,  Y'= -Z,  Z'= Y
for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;

    const [qx, qy, qz, qw] = node.getRotation();   // [0.7071, 0, 0, 0.7071]
    // R = [[1,0,0],[0,0,-1],[0,1,0]]
    const R = [
        [1,       0,       0      ],
        [-2*qy*qz - 2*qx*qw,  1 - 2*qx*qx - 2*qz*qz,  2*qy*qw - 2*qx*qz ],  // simplified
        [ 2*qx*qz - 2*qy*qw,  2*qy*qz + 2*qx*qw,       1 - 2*qx*qx - 2*qy*qy],
    ];
    // Re-derive cleanly from quaternion
    const [x,y,z,w] = [qx,qy,qz,qw];
    const Rm = [
        [1-2*(y*y+z*z),   2*(x*y-z*w),   2*(x*z+y*w)],
        [2*(x*y+z*w),     1-2*(x*x+z*z), 2*(y*z-x*w)],
        [2*(x*z-y*w),     2*(y*z+x*w),   1-2*(x*x+y*y)],
    ];

    for (const prim of mesh.listPrimitives()) {
        for (const semantic of ["POSITION", "NORMAL"]) {
            const acc = prim.getAttribute(semantic);
            if (!acc) continue;
            const arr = acc.getArray();
            const el  = [0, 0, 0];
            for (let v = 0; v < acc.getCount(); v++) {
                acc.getElement(v, el);
                const nx = Rm[0][0]*el[0] + Rm[0][1]*el[1] + Rm[0][2]*el[2];
                const ny = Rm[1][0]*el[0] + Rm[1][1]*el[1] + Rm[1][2]*el[2];
                const nz = Rm[2][0]*el[0] + Rm[2][1]*el[1] + Rm[2][2]*el[2];
                const base = v * acc.getElementSize();
                arr[base]   = nx;
                arr[base+1] = ny;
                arr[base+2] = nz;
            }
            acc.setArray(arr);
        }
    }

    // Zero out the node rotation now that it's baked in
    node.setRotation([0, 0, 0, 1]);
}

// ── Trim back of skull ────────────────────────────────────────────────────────
for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
        const pos    = prim.getAttribute("POSITION");
        const idxAcc = prim.getIndices();
        const idxArr = idxAcc.getArray();
        const el     = [0, 0, 0];

        // Check world-Z range after flatten
        let zMin = Infinity, zMax = -Infinity;
        for (let v = 0; v < pos.getCount(); v++) {
            pos.getElement(v, el);
            if (el[2] < zMin) zMin = el[2];
            if (el[2] > zMax) zMax = el[2];
        }
        console.log(`World-Z range after flatten: ${zMin.toFixed(4)} → ${zMax.toFixed(4)}`);
        console.log(`Keeping world-Z >= ${-Z_BACK_CLIP}  (removing back of skull at negative Z)`);

        const kept = [];
        for (let i = 0; i < idxArr.length; i += 3) {
            const i0 = idxArr[i], i1 = idxArr[i+1], i2 = idxArr[i+2];
            pos.getElement(i0, el); const z0 = el[2];
            pos.getElement(i1, el); const z1 = el[2];
            pos.getElement(i2, el); const z2 = el[2];
            if ((z0 + z1 + z2) / 3 >= -Z_BACK_CLIP) kept.push(i0, i1, i2);
        }
        console.log(`Kept ${kept.length/3} / ${idxArr.length/3} triangles  (removed ${(idxArr.length-kept.length)/3})`);

        // Compact vertices
        const usedSet  = new Set(kept);
        const oldToNew = new Map();
        let next = 0;
        for (const v of usedSet) oldToNew.set(v, next++);

        const newCount = next;
        for (const sem of prim.listSemantics()) {
            const acc    = prim.getAttribute(sem);
            const elSize = acc.getElementSize();
            const Ctor   = acc.getArray().constructor;
            const newArr = new Ctor(newCount * elSize);
            const buf    = new Array(elSize);
            for (const [oldV, newV] of oldToNew) {
                acc.getElement(oldV, buf);
                for (let k = 0; k < elSize; k++) newArr[newV * elSize + k] = buf[k];
            }
            acc.setArray(newArr);
        }

        const newIdx = new Uint32Array(kept.length);
        for (let i = 0; i < kept.length; i++) newIdx[i] = oldToNew.get(kept[i]);
        idxAcc.setArray(newIdx);
        console.log(`After compact: ${newCount} vertices`);
    }
}

// ── Save ──────────────────────────────────────────────────────────────────────
const outBuf = await io.writeBinary(doc);
writeFileSync(OUT, outBuf);
console.log(`Saved → ${OUT}  (${(outBuf.byteLength/1024).toFixed(0)} KB)`);
