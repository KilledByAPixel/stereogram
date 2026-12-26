'use strict';

///////////////////////////////////////////////////////////////////////////////
// RED AND CYAN GLASSES
//
// A style of its own, with nothing hidden. The glasses give each eye its own image, so
// there is no pattern: the object is drawn as a plain solid, from two points of view. It
// is all in shades of gray, one eye's in red and the other's in cyan, because a color
// that is missing from either half would only reach one eye.

import { blur, conditionDepth, makeStages, parseColor, separation, traceOutline } from './engine.js';

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;
const JUMP = 0.07;  // depth change from one pixel to the next that makes an edge

// Light from the upper left, with a soft shadow on whatever is behind the object. Much
// stronger than in a stereogram, where it has to stay out of the way.
function lightSolid(depth, w, h, repeat) {
    const halo = blur(depth, w, h, repeat * 0.2), steep = repeat * 1.6, out = new Float32Array(w * h);
    // Slope at p from the neighbors on either side. Beside an edge, only the closer one counts.
    const slope = (p, q, r) => {
        const back = depth[p] - depth[q], on = depth[r] - depth[p], a = Math.abs(back), b = Math.abs(on);
        return clamp((a < JUMP && b < JUMP ? back + on : 2 * (a < b ? back : on)) * steep, -1.5, 1.5);
    };
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const dx = slope(p, x ? p - 1 : p, x < w - 1 ? p + 1 : p), dy = slope(p, y ? p - w : p, y < h - 1 ? p + w : p);
            const lit = (0.45 * dx + 0.65 * dy + 0.62) / Math.sqrt(1 + dx * dx + dy * dy);
            out[p] = lit - 0.55 + 0.15 * depth[p] - 1.2 * Math.max(0, halo[p] - depth[p]);
        }
    // Slopes mean little right beside an edge, so carry the light over from further in.
    const RIM = 2, rim = new Uint8Array(w * h);
    for (let y = RIM; y < h - RIM; y++)
        for (let x = RIM; x < w - RIM; x++) {
            const p = y * w + x;
            for (let k = 1; k <= RIM; k++)
                if (depth[p] - Math.min(depth[p - k], depth[p + k], depth[p - k * w], depth[p + k * w]) > JUMP * k) rim[p] = 1;
        }
    for (let pass = 0; pass <= RIM; pass++) {
        const last = rim.slice();
        for (let p = 0; p < rim.length; p++) {
            if (!last[p]) continue;
            let sum = 0, n = 0;
            for (const q of [p - 1, p + 1, p - w, p + w])
                if (!last[q] && depth[q] > depth[p] - JUMP) { sum += out[q]; n++; }
            if (n) { out[p] = sum / n; rim[p] = 0; }
        }
    }
    return out;
}

// Soft edges in a depth map are made hard before drawing. Take the pixels that ended up
// level with the backdrop out of the object, or they show as a fringe around it.
function trimMask(mask, depth, w, h) {
    let trimmed = mask;
    for (let pass = 0; pass < 3; pass++) {
        const last = trimmed;
        trimmed = last.slice();
        for (let y = 1; y < h - 1; y++)
            for (let x = 1; x < w - 1; x++) {
                const p = y * w + x, around = [p - 1, p + 1, p - w, p + w];
                if (last[p] && around.some(q => !last[q] && Math.abs(depth[q] - depth[p]) < JUMP)
                    && around.some(q => last[q] && depth[q] - depth[p] > JUMP)) trimmed[p] = 0;
            }
    }
    return trimmed;
}

// Smooth jagged edges by blending along them (after FXAA). Red belongs to one eye, and
// green and blue to the other, so each has edges of its own.
function smoothEdges(source, w, h) {
    const out = source.slice();
    for (const [key, ...channels] of [[0, 0], [1, 1, 2]])
        for (let y = 1; y < h - 1; y++)
            for (let x = 1; x < w - 1; x++) {
                const p = (y * w + x) * 4 + key, up = p - w * 4, down = p + w * 4;
                const a = source[up - 4], b = source[up + 4], c = source[down - 4], d = source[down + 4];
                const lo = Math.min(a, b, c, d, source[p]), hi = Math.max(a, b, c, d, source[p]);
                if (hi - lo < 16) continue;
                let dx = c + d - a - b, dy = a + c - b - d;
                const scale = 1 / (Math.min(Math.abs(dx), Math.abs(dy)) + Math.max((a + b + c + d) / 32, 2));
                dx = clamp(dx * scale, -8, 8);
                dy = clamp(dy * scale, -8, 8);
                const sample = (t, k) => {
                    const u = clamp(x + dx * t, 0, w - 1.001), v = clamp(y + dy * t, 0, h - 1.001);
                    const i = ((v | 0) * w + (u | 0)) * 4 + k, fx = u % 1, fy = v % 1;
                    return (source[i] * (1 - fx) + source[i + 4] * fx) * (1 - fy)
                        + (source[i + w * 4] * (1 - fx) + source[i + w * 4 + 4] * fx) * fy;
                };
                const near = (k) => (sample(-1 / 6, k) + sample(1 / 6, k)) / 2;
                const wide = (k) => near(k) / 2 + (sample(-0.5, k) + sample(0.5, k)) / 4;
                const reach = wide(key), blend = reach < lo || reach > hi ? near : wide;
                for (const k of channels) out[p - key + k] = blend(k);
            }
    return out;
}

export function renderGlasses(job, onProgress = () => {}) {
    const { width: w, height: h, params } = job, count = w * h;
    const { glow, outline, depthScale } = params;
    const repeat = w / 12;  // for the same sizes and amount of depth as a stereogram
    const stage = makeStages(job);

    const depth = stage('depth', [params.invert], () => conditionDepth(job.depth, w, h, params.invert));
    onProgress(0.2);
    const light = stage('light', [params.invert], () => lightSolid(depth, w, h, repeat));
    const mask = stage('mask', [params.invert], () =>
        trimMask(job.mask || depth.map(d => d > 0.02 ? 1 : 0), depth, w, h));
    const line = outline ? stage('line', [params.invert], () =>
        traceOutline(depth, mask, w, h, Math.max(2, repeat * 0.028))) : null;
    const [red, green, blue] = parseColor(params.outlineColor), ink = 0.3 * red + 0.59 * green + 0.11 * blue;
    onProgress(0.6);

    // The screen sits a little in front of the backdrop. The amount of depth matches a
    // stereogram of twelve repeats.
    const shift = (d) => (separation(0.35, repeat, depthScale) - separation(d, repeat, depthScale)) / 2;

    // Where on the surface an eye looks at each pixel of a row, and how near that is.
    const at = new Float32Array(w), seen = new Float32Array(w);
    const look = (row, side) => {
        seen.fill(-1);
        let d0 = depth[row], e0 = side * shift(d0);
        for (let x = 1; x < w; x++) {
            const d1 = depth[row + x], e1 = x + side * shift(d1);
            if (Math.abs(d1 - d0) < JUMP)
                for (let e = Math.max(0, Math.ceil(e0)); e <= e1 && e < w; e++) {
                    const t = e1 > e0 ? (e - e0) / (e1 - e0) : 0, d = d0 + (d1 - d0) * t;
                    if (d > seen[e]) { seen[e] = d; at[e] = x - 1 + t; }
                }
            d0 = d1; e0 = e1;
        }
        // What only this eye sees is a continuation of whichever side is farther back.
        for (let e = 0; e < w; e++) {
            if (seen[e] >= 0) continue;
            let end = e;
            while (end < w && seen[end] < 0) end++;
            const from = end === w || e > 0 && seen[e - 1] < seen[end] ? e - 1 : end;
            for (; e < end; e++) at[e] = from < 0 || from >= w ? e : at[from];
        }
    };

    const pixels = new Uint8ClampedArray(count * 4).fill(255);
    for (let y = 0; y < h; y++) {
        const row = y * w;
        for (const [side, ...channels] of [[1, 0], [-1, 1, 2]]) {  // left eye red, right eye cyan
            look(row, side);
            for (let x = 0; x < w; x++) {
                const a = Math.min(w - 1.001, at[x]), s = row + (a | 0), t = a - (a | 0);
                const between = (map) => map[s] + (map[s + 1] - map[s]) * t;
                const d = between(depth), tone = mask[s] ? 0.6 + 0.15 * d : 0.26 + 0.14 * d;
                // Brighten toward white without ever reaching it, so highlights keep their shape.
                const gain = Math.exp(glow * 3 * between(light));
                let v = tone * gain / (1 + tone * Math.max(0, gain - 1));
                if (line && seen[x] >= 0) v += (ink - v) * between(line) * outline;
                for (const k of channels) pixels[(row + x) * 4 + k] = v * 255;
            }
        }
    }
    return { pixels: smoothEdges(pixels, w, h), width: w, height: h, repeat: 0 };
}
