'use strict';

///////////////////////////////////////////////////////////////////////////////
// 3D MODELS
//
// Reads the triangles out of OBJ and STL files and draws them to a depth map. Only
// the shape matters here, so materials, textures and normals are all ignored.

// OBJ, after the loader in LittleJS: faces of any size, and indices that count from
// 1, or back from the latest point if negative.
function parseOBJ(text) {
    const points = [], out = [];
    for (const line of text.replace(/\\\r?\n/g, ' ').split(/[\r\n]+/)) {
        const parts = line.replace(/#.*/, '').trim().split(/\s+/);
        if (parts[0] === 'v') points.push([+parts[1], +parts[2], +parts[3]]);
        else if (parts[0] === 'f') {
            const face = parts.slice(1).map(part => {
                const i = parseInt(part);
                return points[i < 0 ? points.length + i : i - 1];
            });
            if (face.length < 3 || face.includes(undefined)) continue;
            for (let k = 2; k < face.length; k++) out.push(...face[0], ...face[k - 1], ...face[k]);
        }
    }
    return Float32Array.from(out);
}

// STL comes as text or binary. Either way z is up, so stand it upright.
function parseSTL(buffer) {
    const view = new DataView(buffer), size = buffer.byteLength;
    const room = Math.max(0, Math.floor((size - 84) / 50)), listed = room && view.getUint32(80, true);
    const start = new TextDecoder().decode(new Uint8Array(buffer, 0, Math.min(size, 5)));
    let out;
    // Some binary files start with the word that marks a text one, so trust the size.
    if (start === 'solid' && size !== 84 + 50 * listed) {
        const list = [];
        for (const m of new TextDecoder().decode(buffer).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi))
            list.push(+m[1], +m[2], +m[3]);
        out = Float32Array.from(list.slice(0, list.length - list.length % 9));
    } else {
        out = new Float32Array(Math.min(room, listed) * 9);
        for (let i = 0; i < out.length; i++)
            out[i] = view.getFloat32(84 + (i / 9 | 0) * 50 + 12 + i % 9 * 4, true);
    }
    for (let i = 0; i < out.length; i += 3) {
        const y = out[i + 1];
        out[i + 1] = out[i + 2];
        out[i + 2] = -y;
    }
    return out;
}

export const isModel = (name) => /\.(obj|stl)$/i.test(name);

// Read a file into triangles, nine numbers each, centered and scaled to a unit ball
// with y up and z toward the viewer.
export function parseModel(buffer, name) {
    let all = /\.stl$/i.test(name) ? parseSTL(buffer) : parseOBJ(new TextDecoder().decode(buffer));
    const isGood = (t) => { for (let k = 0; k < 9; k++) if (!Number.isFinite(all[t + k])) return false; return true; };
    let kept = 0;
    for (let t = 0; t < all.length; t += 9)
        if (isGood(t)) { all.copyWithin(kept, t, t + 9); kept += 9; }
    all = all.slice(0, kept);

    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    all.forEach((v, i) => { const k = i % 3; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v; });
    const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2;
    if (!(size > 0 && size < Infinity)) throw new Error('no triangles found');
    return all.map((v, i) => (v - (lo[i % 3] + hi[i % 3]) / 2) / size);
}

///////////////////////////////////////////////////////////////////////////////
// DRAWING

// How an object is placed: spun around its up axis by `yaw`, then tilted toward the
// viewer by `pitch`, always in that order so that it never rolls. Then zoomed, and moved
// by a share of the picture's height. Models can also be tipped over by quarter turns, since
// files don't agree on which way is up.
export const START = { yaw: 0, pitch: 0, tip: 0, zoom: 1, x: 0, y: 0 };

export const CAMERA = 0.3;  // models are seen from slightly above

// Draw a model. Returns a depth map like the ones from
// subjects.js: 0 is the backdrop and the model spans 0.25 to 1.
export function renderModel(triangles, place, w, h) {
    const sc = Math.sin(CAMERA), cc = Math.cos(CAMERA);
    const sp = Math.sin(CAMERA + place.pitch), cp = Math.cos(CAMERA + place.pitch);
    const sy = Math.sin(place.yaw), cy = Math.cos(place.yaw);
    const points = new Float32Array(triangles.length);
    let wide = 1e-6, top = -Infinity, bottom = Infinity;
    for (let p = 0; p < points.length; p += 3) {
        let x = triangles[p], y = triangles[p + 1], z = triangles[p + 2];
        for (let k = 0; k < place.tip; k++) [y, z] = [z, -y];
        // Make room for a whole spin, so that it stays the same size as it turns.
        const around = Math.sqrt(x * x + z * z);
        wide = Math.max(wide, around);
        top = Math.max(top, y * cc + around * sc);
        bottom = Math.min(bottom, y * cc - around * sc);
        [x, z] = [x * cy + z * sy, z * cy - x * sy];
        points[p] = x;
        points[p + 1] = y * cp - z * sp;
        points[p + 2] = z * cp + y * sp;
    }
    // Leave room at the sides, where only one eye can see.
    const scale = Math.min(w * 0.41 / wide, h * 0.9 / (top - bottom)) * place.zoom;
    const midX = w / 2 + place.x * h, midY = h / 2 + place.y * h + (top + bottom) / 2 * scale;

    const out = new Float32Array(w * h).fill(-9);
    for (let p = 0; p < points.length; p += 9) {
        const ax = midX + points[p] * scale - 0.5, ay = midY - points[p + 1] * scale - 0.5, az = points[p + 2];
        const bx = midX + points[p + 3] * scale - 0.5, by = midY - points[p + 4] * scale - 0.5, bz = points[p + 5];
        const cx = midX + points[p + 6] * scale - 0.5, cy = midY - points[p + 7] * scale - 0.5, cz = points[p + 8];
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (!area) continue;
        const fromX = Math.max(0, Math.ceil(Math.min(ax, bx, cx))), toX = Math.min(w - 1, Math.floor(Math.max(ax, bx, cx)));
        const fromY = Math.max(0, Math.ceil(Math.min(ay, by, cy))), toY = Math.min(h - 1, Math.floor(Math.max(ay, by, cy)));
        for (let y = fromY; y <= toY; y++)
            for (let x = fromX; x <= toX; x++) {
                const u = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
                const v = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
                if (u < -1e-5 || v < -1e-5 || u + v > 1.00001) continue;
                const z = az + (bz - az) * u + (cz - az) * v;
                if (z > out[y * w + x]) out[y * w + x] = z;
            }
    }

    let near = -9, far = 9;
    for (const z of out) if (z > -8) { if (z > near) near = z; if (z < far) far = z; }
    // Something flat should look flat, so it doesn't get the full range.
    const range = Math.max(near - far, 0.5 * Math.min(w, h) / scale);
    return out.map(z => z < -8 ? 0 : 1 - 0.75 * (near - z) / range);
}
