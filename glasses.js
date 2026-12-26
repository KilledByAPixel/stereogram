'use strict';

///////////////////////////////////////////////////////////////////////////////
// RED AND CYAN GLASSES
//
// A style of its own, with nothing hidden. The glasses give each eye its own image, so
// the pattern has no work to do: the object is drawn as a solid, from two points of
// view, with just enough texture for the eyes to hold on to.

import { blur, conditionDepth, makeStages, parseColor, separation, traceOutline } from './engine.js';
import { fbm, makeNoise, makePalette, makeRandom } from './patterns.js';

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

// Soft marbling, as a tone and a fine grain for each pixel.
function makeTexture(w, h, unit, grain, seed) {
    const noise = makeNoise(seed + 1), random = makeRandom(seed * 31 + 5), ALL = 512;  // too big to repeat
    const marble = new Float32Array(w * h), speckle = new Float32Array(w * h);
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const u = x / unit, v = y / unit;
            marble[p] = fbm(noise, u + 1.2 * noise(u + 11.3, v + 5.7, ALL, ALL), v + 1.2 * noise(u + 4.1, v + 9.2, ALL, ALL), ALL, ALL, 4);
            speckle[p] = random(grain, -grain);
        }
    return { marble, speckle };
}

// Light from the upper left, with a soft shadow on whatever is behind the object. Much
// stronger than in a stereogram, where it has to stay out of the way.
function lightSolid(depth, w, h, repeat) {
    const soft = blur(depth, w, h, repeat * 0.025), halo = blur(depth, w, h, repeat * 0.2), steep = repeat * 1.6;
    const slope = (a, b) => clamp((soft[b] - soft[a]) * steep, -1.5, 1.5);
    const out = new Float32Array(w * h);
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const dx = slope(x ? p - 1 : p, x < w - 1 ? p + 1 : p), dy = slope(y ? p - w : p, y < h - 1 ? p + w : p);
            const lit = (0.45 * dx + 0.65 * dy + 0.62) / Math.sqrt(1 + dx * dx + dy * dy);
            out[p] = lit - 0.55 + 0.15 * depth[p] - 1.2 * Math.max(0, halo[p] - depth[p]);
        }
    return out;
}

export function renderGlasses(job, onProgress = () => {}) {
    const { width: w, height: h, params } = job, count = w * h;
    const { glow, depthColor, outline, depthScale, textureScale, grain, seed } = params;
    const repeat = w / 12;  // for the same sizes and amount of depth as a stereogram
    const stage = makeStages(job);

    const depth = stage('depth', [params.invert], () => conditionDepth(job.depth, w, h, params.invert));
    onProgress(0.2);
    const { marble, speckle } = stage('texture', [textureScale, grain, seed], () =>
        makeTexture(w, h, repeat * 5 / textureScale, grain * 0.5, seed));
    onProgress(0.5);
    const light = stage('light', [params.invert], () => lightSolid(depth, w, h, repeat));
    const mask = job.mask || depth.map(d => d > 0.02 ? 1 : 0);
    const line = outline ? stage('line', [params.invert], () =>
        traceOutline(depth, mask, w, h, Math.max(2, repeat * 0.028))) : null;
    const { lut, near, far } = makePalette(params), LAST = lut.length / 3 - 1, ink = parseColor(params.outlineColor);
    onProgress(0.6);

    // The screen sits a little in front of the backdrop. The amount of depth matches a
    // stereogram of twelve repeats.
    const shift = (d) => (separation(0.35, repeat, depthScale) - separation(d, repeat, depthScale)) / 2;

    // Where on the surface an eye looks at each pixel of a row: `at` for its shape
    // and `over` for its texture, which carries on behind the object.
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
    const shine = glow * 3, tint = depthColor * 0.75;
    const mirror = (u) => { u = Math.abs(u); return Math.min(w - 1.001, u > w - 1.001 ? 2 * w - 2 - u : u); };
    for (let y = 0; y < h; y++) {
        const row = y * w;
        sum.fill(0);
        for (const [side, matrix] of [[1, LEFT], [-1, RIGHT]]) {
            look(row, side);
            for (let x = 0; x < w; x++) {
                const a = mirror(at[x]), s = row + (a | 0), t = a - (a | 0);
                const b = mirror(over[x]), q = row + (b | 0), r = b - (b | 0);
                const between = (map) => map[s] + (map[s + 1] - map[s]) * t;
                const d = between(depth), vein = marble[q] + (marble[q + 1] - marble[q]) * r;
                // The object takes the brighter colors, the backdrop the darker ones.
                const tone = (mask[s] ? 0.38 + 0.24 * d : 0.14 + 0.16 * d) + vein * 0.2;
                const i = Math.round(clamp(tone) * LAST) * 3;
                const gain = Math.exp(shine * between(light) + vein * 0.3) * (1 + speckle[q] + (speckle[q + 1] - speckle[q]) * r);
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
                if (line && over[x] === at[x]) {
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
    return { pixels, width: w, height: h, repeat: 0 };
}
