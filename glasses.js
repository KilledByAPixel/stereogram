'use strict';

///////////////////////////////////////////////////////////////////////////////
// RED AND CYAN GLASSES
//
// The same scene without the hidden picture. The glasses give each eye an image of
// its own, so instead of linking repeats the pattern is laid over the surface once
// and drawn from two points of view.

import { conditionDepth, lightSurface, makeStages, parseColor, separation, traceOutline, traceThreads } from './engine.js';
import { paintThreads } from './patterns.js';

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;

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

const PATTERN_REPEATS = 6;  // the pattern still repeats, to keep it quick to paint

export function renderGlasses(job, onProgress = () => {}) {
    const { width: w, height: h, params } = job, count = w * h, fine = 2;
    const { glow, depthColor, outline, outlineColor, depthScale, ...art } = params;
    const stage = makeStages(job);

    const depth = stage('depth', [params.invert], () => conditionDepth(job.depth, w, h, params.invert));
    onProgress(0.1);

    // Painting the threads of an empty scene makes artwork that wraps around, as long
    // as nothing is cut off by the sides.
    const repeat = Math.round(w / PATTERN_REPEATS), tw = repeat * fine;
    const threads = stage('threads', ['glasses'], () =>
        ({ ...traceThreads(new Float32Array(count), w, h, repeat, 0, fine), margin: repeat * 0.8 }));
    const { data, edges, down, near, far } = stage('paint', [art, job.patternVersion], () =>
        paintThreads(threads, { ...params, textureScale: params.textureScale * params.repeatCount / PATTERN_REPEATS },
            { depth, w, h, lift: null, image: job.patternImage }));
    onProgress(0.7);

    const ink = parseColor(outlineColor), tile = new Float32Array(tw * h * 3);
    for (let y = 0, q = 0; y < h; y++)
        for (let x = 0; x < tw; x++, q += 3) {
            const id = threads.ids[y * threads.W + threads.origin + x];
            for (let slot = id * down; slot < (id + 1) * down; slot++) {
                const a = edges[slot] * (outline || 0);
                for (let k = 0; k < 3; k++) tile[q + k] += (data[slot * 3 + k] * (1 - a) + ink[k] * a) / down;
            }
        }
    const light = glow ? lightSurface(depth, w, h, w / params.repeatCount) : null;
    const line = outline ? traceOutline(depth, job.mask || depth.map(d => d > 0.02 ? 1 : 0), w, h,
        Math.max(2, w / params.repeatCount * 0.028)) : null;

    // The screen sits a little in front of the backdrop. The amount of depth matches a
    // stereogram of twelve repeats.
    const shift = (d) => (separation(0.35, w / 12, depthScale) - separation(d, w / 12, depthScale)) / 2;

    // Where on the surface an eye looks at each pixel of a row: `at` for light and color
    // and `over` for artwork, which carries on behind the object.
    const at = new Float32Array(w), over = new Float32Array(w), seen = new Float32Array(w), JUMP = 0.07;
    const look = (row, side) => {
        seen.fill(-1);
        let d0 = depth[row], e0 = side * shift(d0);
        for (let x = 1; x < w; x++) {
            const d1 = depth[row + x], e1 = x + side * shift(d1);
            if (Math.abs(d1 - d0) < JUMP)
                for (let e = Math.max(0, Math.ceil(e0)); e <= e1 && e < w; e++) {
                    const t = e1 > e0 ? (e - e0) / (e1 - e0) : 0, d = d0 + (d1 - d0) * t;
                    if (d > seen[e]) { seen[e] = d; at[e] = over[e] = x - 1 + t; }
                }
            d0 = d1; e0 = e1;
        }
        // What only this eye sees is a continuation of whichever side is farther back.
        for (let e = 0; e < w; e++) {
            if (seen[e] >= 0) continue;
            let end = e;
            while (end < w && seen[end] < 0) end++;
            const from = end === w || e > 0 && seen[e - 1] < seen[end] ? e - 1 : end;
            for (; e < end; e++) {
                at[e] = from < 0 || from >= w ? e : at[from];
                over[e] = at[e] + (from < 0 || from >= w ? 0 : e - from);
            }
        }
    };

    const pixels = new Uint8ClampedArray(count * 4), sum = new Float32Array(w * 3), rgb = [0, 0, 0];
    const shine = (glow || 0) * 1.1, tint = (depthColor || 0) * 0.75;
    for (let y = 0; y < h; y++) {
        const row = y * w;
        sum.fill(0);
        for (const [side, matrix] of [[1, LEFT], [-1, RIGHT]]) {
            look(row, side);
            for (let x = 0; x < w; x++) {
                rgb.fill(0);
                for (let k = 0; k < fine; k++) {
                    const u = over[x] * fine + k, i = Math.floor(u), t = u - i;
                    const p = (y * tw + ((i % tw) + tw) % tw) * 3, q = (y * tw + ((i + 1) % tw + tw) % tw) * 3;
                    for (let c = 0; c < 3; c++) rgb[c] += (tile[p + c] * (1 - t) + tile[q + c] * t) / fine;
                }
                const s = row + clamp(Math.round(at[x]), 0, w - 1);
                if (line && over[x] === at[x]) for (let c = 0; c < 3; c++) rgb[c] += (ink[c] - rgb[c]) * line[s] * outline;
                if (tint) {
                    const m = clamp(depth[s] * 1.5) * tint, k = tint * 0.5 * (1 - clamp(depth[s] * 2.5));
                    const lum = 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2];
                    for (let c = 0; c < 3; c++) {
                        rgb[c] += (near[c] * lum - rgb[c]) * m;
                        rgb[c] += (far[c] * lum - rgb[c]) * k;
                    }
                }
                const gain = light ? Math.exp(shine * light[s]) : 1;
                for (let c = 0; c < 3; c++) rgb[c] = toLinear[clamp(rgb[c] * gain) * 1024 | 0];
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
    return { pixels, width: w, height: h, repeat: 0 };
}
