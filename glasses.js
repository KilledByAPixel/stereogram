'use strict';

///////////////////////////////////////////////////////////////////////////////
// RED AND CYAN GLASSES
//
// A style of its own, with nothing hidden. The glasses give each eye its own image, so
// there is no pattern: the object is drawn as a plain solid, from two points of view.

import { blur, conditionDepth, makeStages, parseColor, separation, traceOutline } from './engine.js';
import { makePalette } from './patterns.js';

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;
const JUMP = 0.07;  // depth change from one pixel to the next that makes an edge

// How much of the red, green and blue seen by each eye goes into each color of the
// picture (Dubois, for red and cyan filters). This keeps most of the color while
// hiding each eye's image from the other. It works on linear light.
const LEFT  = [[0.4561, 0.500484, 0.176381], [-0.0400822, -0.0378246, -0.0157589], [-0.0152161, -0.0205971, -0.00546856]];
const RIGHT = [[-0.0434706, -0.0879388, -0.00155529], [0.378476, 0.73364, -0.0184503], [-0.0721527, -0.112961, 1.2264]];

const toLinear = Float32Array.from({ length: 1025 }, (_, i) => {
    const v = i / 1024;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
});
const toScreen = Uint8Array.from({ length: 4097 }, (_, i) => {
    const v = i / 4096;
    return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));
});

// Light from the upper left, with a soft shadow on whatever is behind the object. Much
// stronger than in a stereogram, where it has to stay out of the way.
function lightSolid(depth, w, h, repeat) {
    const halo = blur(depth, w, h, repeat * 0.2), steep = repeat * 1.6, out = new Float32Array(w * h);
    // Slope at p from the neighbors on either side, except across an edge.
    const slope = (p, q, r) => {
        const back = Math.abs(depth[p] - depth[q]) < JUMP, on = Math.abs(depth[r] - depth[p]) < JUMP;
        const rise = (back ? depth[p] - depth[q] : 0) + (on ? depth[r] - depth[p] : 0);
        return clamp(rise * (back && on ? 1 : 2) * steep, -1.5, 1.5);
    };
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const dx = slope(p, x ? p - 1 : p, x < w - 1 ? p + 1 : p), dy = slope(p, y ? p - w : p, y < h - 1 ? p + w : p);
            const lit = (0.45 * dx + 0.65 * dy + 0.62) / Math.sqrt(1 + dx * dx + dy * dy);
            out[p] = lit - 0.55 + 0.15 * depth[p] - 1.2 * Math.max(0, halo[p] - depth[p]);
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
    const { glow, depthColor, outline, depthScale } = params;
    const repeat = w / 12;  // for the same sizes and amount of depth as a stereogram
    const stage = makeStages(job);

    const depth = stage('depth', [params.invert], () => conditionDepth(job.depth, w, h, params.invert));
    onProgress(0.2);
    const light = stage('light', [params.invert], () => lightSolid(depth, w, h, repeat));
    const mask = stage('mask', [params.invert], () =>
        trimMask(job.mask || depth.map(d => d > 0.02 ? 1 : 0), depth, w, h));
    const line = outline ? stage('line', [params.invert], () =>
        traceOutline(depth, mask, w, h, Math.max(2, repeat * 0.028))) : null;
    const { lut, near, far } = makePalette(params), LAST = lut.length / 3 - 1, ink = parseColor(params.outlineColor);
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

    const pixels = new Uint8ClampedArray(count * 4), sum = new Float32Array(w * 3), rgb = [0, 0, 0];
    const shine = glow * 3, tint = depthColor * 0.75;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        sum.fill(0);
        for (const [side, matrix] of [[1, LEFT], [-1, RIGHT]]) {
            look(row, side);
            for (let x = 0; x < w; x++) {
                const a = Math.min(w - 1.001, at[x]), s = row + (a | 0), t = a - (a | 0);
                const between = (map) => map[s] + (map[s + 1] - map[s]) * t;
                const d = between(depth);
                // The object takes the brighter colors, the backdrop the darker ones.
                const tone = mask[s] ? 0.38 + 0.24 * d : 0.14 + 0.16 * d;
                const i = Math.round(tone * LAST) * 3, gain = Math.exp(shine * between(light));
                // Brighten toward white without ever reaching it, so highlights keep their shape.
                for (let c = 0; c < 3; c++) rgb[c] = lut[i + c] * gain / (1 + lut[i + c] * Math.max(0, gain - 1));
                if (tint) {
                    const m = clamp(d * 1.5) * tint, k = tint * 0.5 * (1 - clamp(d * 2.5));
                    const lum = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
                    for (let c = 0; c < 3; c++) {
                        rgb[c] += (near[c] * lum - rgb[c]) * m;
                        rgb[c] += (far[c] * lum - rgb[c]) * k;
                    }
                }
                if (line && seen[x] >= 0) {
                    const cover = between(line) * outline;
                    for (let c = 0; c < 3; c++) rgb[c] += (ink[c] - rgb[c]) * cover;
                }
                for (let c = 0; c < 3; c++) rgb[c] = toLinear[clamp(rgb[c]) * 1024 | 0];
                for (let c = 0; c < 3; c++)
                    sum[x * 3 + c] += matrix[c][0] * rgb[0] + matrix[c][1] * rgb[1] + matrix[c][2] * rgb[2];
            }
        }
        for (let x = 0; x < w; x++) {
            const p = (row + x) * 4;
            for (let c = 0; c < 3; c++) pixels[p + c] = toScreen[clamp(sum[x * 3 + c]) * 4096 | 0];
            pixels[p + 3] = 255;
        }
    }
    return { pixels: smoothEdges(pixels, w, h), width: w, height: h, repeat: 0 };
}
