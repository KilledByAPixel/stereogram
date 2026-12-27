'use strict';

///////////////////////////////////////////////////////////////////////////////
// THREADWEAVE - autostereogram engine
//
// No DOM in here, so it runs in a worker, on the page, or in node.
//
// The idea: when a stereogram is fused, each visible surface point is seen at
// two pixels, one per eye. Link every such pair and each row falls apart into
// "threads" - chains of pixels that hop across the image, one hop per repeat.
// The 3D shape depends only on the links, so all pixels on a thread must match,
// but WHICH color a thread gets is completely free. The steps:
//
//   1. conditionDepth  sharpen silhouettes that were blurred by antialiasing
//   2. linkRow         find the links, dropping points only one eye can see
//   3. traceThreads    follow the links and number the threads
//   4. paintThreads    paint artwork straight onto them (see patterns.js)
//   5. lineThreads     outline the object, if wanted
//   6. weaveRow        spread the object's own light and color along threads
//   7. compose         put it all together, antialiased

import { paintThreads } from './patterns.js';

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;

///////////////////////////////////////////////////////////////////////////////
// DEPTH

// Separation of the two images of a point, for depth 0 (far) to 1 (near).
// This is the real viewing geometry for eyes EYE_SPAN repeats apart, so evenly
// spaced depths look evenly spaced and round things look round.
const EYE_SPAN = 2.2;
export function separation(depth, repeat, depthScale) {
    const far = 1 / (EYE_SPAN - 1), near = 1 / (EYE_SPAN - 1 + depthScale);
    return repeat * (EYE_SPAN - 1 / (far + (near - far) * depth));
}

// True when everything touching a pixel is within `tolerance` of it. Most of a
// depth map is like this, so it is the way to skip work.
const isFlat = (depth, i, w, tolerance) => {
    const d = depth[i];
    return Math.abs(depth[i - 1] - d) < tolerance && Math.abs(depth[i + 1] - d) < tolerance &&
        Math.abs(depth[i - w] - d) < tolerance && Math.abs(depth[i + w] - d) < tolerance &&
        Math.abs(depth[i - w - 1] - d) < tolerance && Math.abs(depth[i - w + 1] - d) < tolerance &&
        Math.abs(depth[i + w - 1] - d) < tolerance && Math.abs(depth[i + w + 1] - d) < tolerance;
};

// Depth maps often arrive dithered, compressed, or with only a few grey levels.
// In a picture that is invisible, but here every stray pixel is a hole or spike
// in the surface and every grey step is a terrace.
function cleanDepth(depth, w, h) {
    // Replace specks by the local median. Bigger jumps are left alone, since
    // those are real detail rather than noise.
    const out = new Float32Array(depth), samples = new Float32Array(25);
    for (let y = 2; y < h - 2; y++)
        for (let x = 2; x < w - 2; x++) {
            // A speck sticks out from the line between its neighbors; a slope doesn't.
            const i = y * w + x, d = depth[i] * 2;
            if (Math.abs(depth[i - 1] + depth[i + 1] - d) < 0.012 &&
                Math.abs(depth[i - w] + depth[i + w] - d) < 0.012) continue;
            for (let dy = -2, n = 0; dy <= 2; dy++)
                for (let dx = -2; dx <= 2; dx++) samples[n++] = depth[i + dy * w + dx];
            const median = samples.sort()[12];
            if (Math.abs(median - depth[i]) < 0.15) out[i] = median;
        }

    // Smooth out the steps. Samples are used in opposite pairs, and only while
    // both stay near the center value, so slopes and edges keep their shape.
    const reach = 5, stride = Math.max(1, Math.round(w / 1280)), near = 0.035;
    let from = out, to = depth;
    for (let pass = 0; pass < 4; pass++) {
        const step = (pass & 1 ? w : 1) * stride;
        for (let y = 0, i = 0; y < h; y++)
            for (let x = 0; x < w; x++, i++) {
                const d = from[i];
                const room = pass & 1 ? Math.min(y, h - 1 - y) : Math.min(x, w - 1 - x);
                const last = Math.min(reach, room / stride | 0);
                let sum = d, n = 1;
                for (let k = 1; k <= last; k++) {
                    const a = from[i - k * step], b = from[i + k * step];
                    if (Math.abs(a - d) > near || Math.abs(b - d) > near) break;
                    sum += a + b; n += 2;
                }
                to[i] = sum / n;
            }
        [from, to] = [to, from];
    }
    return from;
}

// Antialiased or resized depth maps have in-between values along silhouettes,
// which would stand in space as a flimsy wall joining object to background.
// Push those pixels to whichever side they are closest to.
export function conditionDepth(source, w, h, invert) {
    let depth = new Float32Array(w * h);
    for (let i = 0; i < depth.length; i++) {
        const d = clamp(source[i] || 0);
        depth[i] = invert ? 1 - d : d;
    }
    depth = cleanDepth(depth, w, h);
    const passes = Math.max(2, Math.round(w / 960));
    for (let pass = 0; pass < passes; pass++) {
        const out = new Float32Array(depth);
        for (let y = 1; y < h - 1; y++)
            for (let x = 1; x < w - 1; x++) {
                const i = y * w + x, d = depth[i];
                if (isFlat(depth, i, w, 0.03)) continue;
                let lo = d, hi = d;
                for (let dy = -w; dy <= w; dy += w)
                    for (let dx = -1; dx <= 1; dx++) {
                        const near = depth[i + dy + dx];
                        if (near < lo) lo = near;
                        if (near > hi) hi = near;
                    }
                if (hi - lo > 0.12)
                    out[i] = d - lo < hi - d ? lo : hi;
            }
        depth = out;
    }
    return depth;
}

// Box blur with clamped edges, run twice for a smooth falloff. Both directions
// walk memory in row order, which matters a lot at 4K.
export function blur(src, w, h, radius) {
    radius = Math.max(1, Math.round(radius));
    const scale = 1 / (radius * 2 + 1), sums = new Float64Array(w);
    const across = new Float32Array(w * h);
    let from = src;
    for (let pass = 0; pass < 2; pass++) {
        const out = new Float32Array(w * h);
        for (let y = 0; y < h; y++) {
            const row = y * w, last = row + w - 1;
            let sum = from[row] * (radius + 1);
            for (let k = 1; k <= radius; k++) sum += from[Math.min(last, row + k)];
            for (let i = row; i <= last; i++) {
                across[i] = sum * scale;
                sum += from[Math.min(last, i + radius + 1)] - from[Math.max(row, i - radius)];
            }
        }
        for (let x = 0; x < w; x++) sums[x] = across[x] * (radius + 1);
        for (let k = 1; k <= radius; k++)
            for (let x = 0, row = Math.min(h - 1, k) * w; x < w; x++) sums[x] += across[row + x];
        for (let y = 0; y < h; y++) {
            const row = y * w;
            const add = Math.min(h - 1, y + radius + 1) * w, drop = Math.max(0, y - radius) * w;
            for (let x = 0; x < w; x++) {
                out[row + x] = sums[x] * scale;
                sums[x] += across[add + x] - across[drop + x];
            }
        }
        from = out;
    }
    return from;
}

///////////////////////////////////////////////////////////////////////////////
// LINKS

// Surface slopes above this many pixels of separation per pixel are treated as
// a tear. Past 2 one eye cannot see the surface at all, and well before that
// the pattern smears and the eyes give up.
const TEAR = 1.1;

// For one row, find what each eye sees at every pixel.
//   sepR[i]: separation of the point the right eye sees at i (partner i - sep)
//   sepL[i]: same for the left eye                          (partner i + sep)
// linkR / linkL say whether the other eye can see that point too.
function linkRow(sep, w, sepR, sepL, linkR, linkL, offset) {
    for (let i = 0; i < w; i++) sepR[offset + i] = sepL[offset + i] = 1e9;

    const splat = (buffer, p0, p1, s0, s1) => {
        const end = Math.min(w - 1, Math.floor(p1));
        for (let i = Math.max(0, Math.ceil(p0)); i <= end; i++) {
            const s = s0 + (s1 - s0) * (i - p0) / (p1 - p0);
            if (s < buffer[offset + i]) buffer[offset + i] = s;  // nearest wins
        }
    };
    for (let x = 0; x < w - 1; x++) {
        const a = sep[x], b = sep[x + 1];
        if (Math.abs(b - a) > TEAR) continue;
        splat(sepR, x + a / 2, x + 1 + b / 2, a, b);
        splat(sepL, x - a / 2, x + 1 - b / 2, a, b);
    }

    // A link is real only when both eyes agree on it.
    const agrees = (buffer, position, s) => {
        const j = Math.floor(position);
        return j >= 0 && j < w - 1 &&
            (Math.abs(buffer[offset + j] - s) < 0.8 ||
             Math.abs(buffer[offset + j + 1] - s) < 0.8);
    };
    for (let i = 0; i < w; i++) {
        const r = sepR[offset + i], l = sepL[offset + i];
        linkR[offset + i] = r < 1e8 && agrees(sepL, i - r, r) ? 1 : 0;
        linkL[offset + i] = l < 1e8 && agrees(sepR, i + l, l) ? 1 : 0;
    }

    // Pixels that look through a tear see background: use the farther side.
    for (const buffer of [sepR, sepL])
        for (let i = 0; i < w; i++) {
            if (buffer[offset + i] < 1e8) continue;
            let end = i;
            while (end < w && buffer[offset + end] > 1e8) end++;
            const before = i > 0 ? buffer[offset + i - 1] : 0;
            const after = end < w ? buffer[offset + end] : 0;
            const fill = Math.max(before, after) || sep[i];
            for (; i < end; i++) buffer[offset + i] = fill;
        }
}

///////////////////////////////////////////////////////////////////////////////
// THREADS

// Follow the links in every row and give each thread a number, so that all the
// pixels on it can share one color. Works on a grid `fine` times finer than the
// picture across, which keeps slopes smooth and edges antialiased.
//
// The central strip starts one thread per column and everything else follows the
// links outward from it. Starting at the center means distortion caused by the
// object builds up half as far, and evenly on both sides.
//
// Classic methods fill the gaps beside an object by smearing or recopying nearby
// pattern, and that is where false echoes come from: the copy repeats at the wrong
// distance and then propagates across the row. Here a gap starts new threads.
function traceThreads(depth, w, h, repeat, depthScale, fine) {
    const W = w * fine, P = repeat * fine, origin = (W - P) >> 1;
    const sep = new Float32Array(W), sepR = new Float32Array(W), sepL = new Float32Array(W);
    const linkR = new Uint8Array(W), linkL = new Uint8Array(W);
    const hop = new Int16Array(W * h), gap = new Uint8Array(W * h), ends = new Int32Array(h);
    const across = new Float32Array(w);
    for (let y = 0; y < h; y++) {
        const offset = y * W;
        for (let x = 0; x < w; x++) across[x] = separation(depth[y * w + x], P, depthScale);
        for (let i = 0; i < W; i++) {
            const at = clamp((i + 0.5) / fine - 0.5, 0, w - 1), x = Math.min(w - 2, at | 0);
            sep[i] = across[x] + (across[x + 1] - across[x]) * (at - x);
        }
        linkRow(sep, W, sepR, sepL, linkR, linkL, 0);
        const hasInner = (i) => linkR[i] && i - sepR[i] >= origin;
        let end = origin;
        while (end < W && !hasInner(end)) end++;
        ends[y] = end;
        for (let i = end; i < W; i++)
            if (hasInner(i)) hop[offset + i] = -Math.max(1, Math.round(sepR[i])); else gap[offset + i] = 1;
        for (let i = 0; i < origin; i++)
            if (linkL[i]) hop[offset + i] = Math.max(1, Math.round(sepL[i])); else gap[offset + i] = 1;
    }

    const ids = new Int32Array(W * h);
    let roots = new Int32Array(W * h >> 2), count = 0;
    const start = (p) => {
        if (count === roots.length) { const more = new Int32Array(count * 2); more.set(roots); roots = more; }
        roots[count] = p; ids[p] = count++;
    };
    // Average width of a gap over a few rows. Along a nearly level edge a gap can
    // be many pixels wide yet only one row tall, and that should count as thin.
    const minFresh = P * 0.04;
    const thickness = (y, lo, hi) => {
        const x0 = Math.max(0, lo - 2 * fine), x1 = Math.min(W - 1, hi + 2 * fine);
        const y0 = Math.max(0, y - 3), y1 = Math.min(h - 1, y + 3);
        let sum = 0;
        for (let row = y0; row <= y1; row++)
            for (let x = x0; x <= x1; x++) sum += gap[row * W + x];
        return sum / (y1 - y0 + 1);
    };
    for (let y = 0; y < h; y++) {
        const offset = y * W;
        // Gaps too thin to hold artwork would show as stray lines, so they carry on
        // the pattern beside them, or above them if they run sideways.
        const reveal = (from, to, step) => {
            const lo = Math.min(from, to - step), hi = Math.max(from, to - step);
            const thick = thickness(y, lo, hi), fresh = thick >= minFresh;
            const sideways = y > 0 && hi - lo > thick * 2;
            const inner = offset + from - step;
            for (let i = from; i !== to; i += step) {
                const p = offset + i;
                if (fresh) start(p);
                else if (sideways) ids[p] = ids[p - W];
                else ids[p] = ids[roots[ids[inner]] + p - inner];
            }
        };
        const walk = (from, to, step) => {
            for (let i = from; i !== to;) {
                const p = offset + i;
                if (!gap[p]) { ids[p] = ids[p + hop[p]]; i += step; continue; }
                const first = i;
                while (i !== to && gap[offset + i]) i += step;
                reveal(first, i, step);
            }
        };
        for (let i = origin; i < ends[y]; i++) start(offset + i);
        walk(ends[y], W, 1);
        walk(origin - 1, -1, -1);
    }
    roots = roots.slice(0, count);
    return { ids, roots, count, W, w, h, fine, repeat, origin, ends };
}

///////////////////////////////////////////////////////////////////////////////
// WEAVING THE OBJECT INTO THE PATTERN

// Paint a target onto the threads. The target is defined on the 3D surface, so
// each pixel asks for the average of what the left and right eye see there.
// Neighbors along a thread are then pulled together by `hold`:
//   1 = whole thread identical (perfect match, strongest repeats)
//   0 = target painted as is   (no repeats, but the eyes disagree)
// This is the exact smoother for a chain with springs between the links, and
// takes one sweep each way.
function weaveRow(target, w, hold, sepR, sepL, linkR, linkL, offset, out, tmp) {
    const { want, right, rightN, left, leftN } = tmp;
    const pick = (x) => target[offset + (x <= 0 ? 0 : x >= w - 1 ? w - 1 : Math.round(x))];
    for (let i = 0; i < w; i++) {
        const p = offset + i;
        want[i] = (pick(i - sepR[p] / 2) + pick(i + sepL[p] / 2)) / 2;
    }
    const sweep = (i, at, value, norm) => {
        const a = Math.floor(at), t = at - a;
        value[i] = want[i] + hold * (value[a] + (value[a + 1] - value[a]) * t);
        norm[i] = 1 + hold * (norm[a] + (norm[a + 1] - norm[a]) * t);
    };
    for (let i = 0; i < w; i++) {
        const p = offset + i;
        if (linkR[p]) sweep(i, i - sepR[p], right, rightN);
        else { right[i] = want[i]; rightN[i] = 1; }
    }
    for (let i = w; i--;) {
        const p = offset + i;
        if (linkL[p]) sweep(i, i + sepL[p], left, leftN);
        else { left[i] = want[i]; leftN[i] = 1; }
    }
    for (let i = 0; i < w; i++)
        out[offset + i] = (right[i] + left[i] - want[i]) / (rightN[i] + leftN[i] - 1);
}

// Light the object from the upper left, with a soft dark halo behind it.
function lightSurface(depth, w, h, repeat) {
    const smooth = blur(depth, w, h, repeat * 0.02);
    const halo = blur(depth, w, h, repeat * 0.16);
    const out = new Float32Array(w * h);
    const relief = repeat * 0.45;
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const dx = (smooth[p + (x < w - 1 ? 1 : 0)] - smooth[p - (x ? 1 : 0)]) * relief;
            const dy = (smooth[p + (y < h - 1 ? w : 0)] - smooth[p - (y ? w : 0)]) * relief;
            const lit = (0.45 * dx + 0.65 * dy + 0.62) / Math.sqrt(1 + dx * dx + dy * dy);
            out[p] = 1.3 * (lit - 0.62) + 0.75 * (depth[p] - 0.3)
                - 1.3 * Math.max(0, halo[p] - depth[p]);
        }
    return out;
}

///////////////////////////////////////////////////////////////////////////////
// OUTLINE
//
// A line along the object's edge, painted onto the threads like any other artwork.
// It repeats across the whole picture, where it mixes with the lines around the
// shapes in the pattern, and both eyes agree on every copy. Only the copy that lies
// on a real edge has a drop in depth beside it, so that is the one that stands out.

// Trace a line just inside the edge of the object, and along folds where one part
// of it passes in front of another, so that it lies on the near surface.
export function traceOutline(depth, mask, w, h, width) {
    const STEP = 0.07, FOLD = 0.2, far = width + 2, dist = new Float32Array(w * h).fill(far);
    const reach = (p, q, cost) => {
        if (dist[q] + cost < dist[p] && Math.abs(depth[p] - depth[q]) < STEP && mask[p]) dist[p] = dist[q] + cost;
    };
    for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
            const p = y * w + x;
            if (mask[p] < 0.5) continue;
            for (const q of [p - 1, p + 1, p - w, p + w])
                if (mask[q] < 0.5 || depth[p] - depth[q] > FOLD) dist[p] = 0.5;
        }
    for (let y = 1; y < h - 1; y++)
        for (let x = 1; x < w - 1; x++) {
            const p = y * w + x;
            reach(p, p - 1, 1); reach(p, p - w, 1); reach(p, p - w - 1, 1.41); reach(p, p - w + 1, 1.41);
        }
    for (let y = h - 2; y > 0; y--)
        for (let x = w - 2; x > 0; x--) {
            const p = y * w + x;
            reach(p, p + 1, 1); reach(p, p + w, 1); reach(p, p + w + 1, 1.41); reach(p, p + w - 1, 1.41);
        }
    return dist.map(d => clamp(width + 0.5 - d));
}

// The object's lines only echo across the rows it covers. Carry them on above and
// below it by repeating a stretch of the same lines, back and forth so that they join
// up. These lie flat on whatever is there, so they stay part of the background.
function continueLines(line, w, h, repeat) {
    const load = new Float32Array(h);
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++) load[y] += line[p++];
    const top = load.findIndex(v => v > 0), bottom = load.findLastIndex(v => v > 0);
    if (top < 0) return line;

    const out = line.slice(), tall = bottom - top + 1;
    const usual = load.slice(top, bottom + 1).sort()[tall >> 1] || 1;
    const fill = (start, dir, gap, shift) => {
        if (gap < 1) return;
        // Use the most typical stretch, away from rows where the lines pile up.
        const long = Math.max(1, Math.min(gap, Math.round(tall * 0.6)));
        let from = top, best = Infinity;
        for (let y = top; y + long <= bottom + 1; y++) {
            let sum = 0, peak = 0;
            for (let i = y; i < y + long; i++) { sum += load[i]; peak = Math.max(peak, load[i]); }
            const score = peak / usual + 2 * Math.abs(sum / long / usual - 1);
            if (score < best) { best = score; from = y; }
        }
        for (let i = 0; i < gap; i++) {
            const m = i % (long * 2), src = (from + (m < long ? m : long * 2 - 1 - m)) * w;
            const to = (start + i * dir) * w, fade = clamp((i + 1) / (repeat * 0.08));
            for (let x = 0; x + shift < w; x++) out[to + x + shift] = line[src + x] * fade;
        }
    };
    fill(top - 1, -1, top, Math.round(repeat * 0.4));
    fill(bottom + 1, 1, h - 1 - bottom, Math.round(repeat * 0.7));
    return out;
}

export const parseColor = (color) => [1, 3, 5].map(i => parseInt((color || '#140c28').slice(i, i + 2), 16) / 255);

// Find the threads that pass through a line on the surface. Returns its strength
// on each thread.
function lineThreads(line, depth, { ids, count, W, w, h, fine, repeat }, depthScale) {
    const out = new Float32Array(count), parts = fine * 2;
    for (let y = 0; y < h; y++)
        for (let x = 1; x < w - 1; x++) {
            const p = y * w + x, a = line[p];
            if (!a) continue;
            for (let k = 0; k < parts; k++) {
                const t = (k + 0.5) / parts - 0.5, q = t < 0 ? p - 1 : p + 1;
                const lean = Math.abs(depth[q] - depth[p]) < 0.05 ? (depth[q] - depth[p]) * Math.abs(t) : 0;
                const half = separation(depth[p] + lean, repeat, depthScale) / 2;
                for (const side of [-half, half]) {
                    const i = Math.floor((x + 0.5 + t + side) * fine);
                    if (i < 0 || i >= W) continue;
                    const id = ids[y * W + i];
                    if (a > out[id]) out[id] = a;
                }
            }
        }
    return out;
}

///////////////////////////////////////////////////////////////////////////////
// AUTO DEPTH

// Strongest depth that keeps the share of pixels only one eye can see, and the
// share of badly stretched surface, small enough to fuse comfortably.
export function recommendDepth(source, w, h, params) {
    const depth = conditionDepth(source, w, h, params.invert);
    const repeat = Math.round(w / params.repeatCount);
    const sep = new Float32Array(w);
    const rows = [new Float32Array(w), new Float32Array(w), new Uint8Array(w), new Uint8Array(w)];
    const stride = Math.max(1, Math.round(h / 90));
    let best = 0.12;
    for (let scale = best; scale <= 0.361; scale += 0.03) {
        let lost = 0, total = 0;
        for (let y = stride >> 1; y < h; y += stride) {
            for (let x = 0; x < w; x++) sep[x] = separation(depth[y * w + x], repeat, scale);
            linkRow(sep, w, ...rows, 0);
            for (let i = repeat; i < w; i++, total++)
                if (!rows[2][i] || Math.abs(rows[0][i] - rows[0][i - 1]) > 0.6) lost++;
        }
        if (lost / total > 0.045) break;
        best = scale;
    }
    return best;
}

///////////////////////////////////////////////////////////////////////////////
// RENDER

// Remember the result of each stage in the job's cache, until its inputs change.
export function makeStages({ cache = {} }) {
    return (name, inputs, work) => {
        const key = JSON.stringify(inputs);
        if (cache[name]?.key !== key) {
            cache[name] = null;  // let go of the old one first
            cache[name] = { key, result: work() };
        }
        return cache[name].result;
    };
}

// Pass the same `cache` object with every job that has the same depth map, and only
// the stages that a change affects are done again.
export function renderStereogram(job, onProgress = () => {}) {
    const { width: w, height: h, params } = job;
    const count = w * h;
    const repeat = Math.round(w / params.repeatCount);

    const stage = makeStages(job);

    const depth = stage('depth', [params.invert], () => conditionDepth(job.depth, w, h, params.invert));
    onProgress(0.05);

    const shape = [params.invert, repeat, params.depthScale];
    const { sepR, sepL, linkR, linkL } = stage('links', shape, () => {
        const sepR = new Float32Array(count), sepL = new Float32Array(count);
        const linkR = new Uint8Array(count), linkL = new Uint8Array(count);
        const sep = new Float32Array(w);
        for (let y = 0; y < h; y++) {
            const offset = y * w;
            for (let x = 0; x < w; x++)
                sep[x] = separation(depth[offset + x], repeat, params.depthScale);
            linkRow(sep, w, sepR, sepL, linkR, linkL, offset);
        }
        return { sepR, sepL, linkR, linkL };
    });
    const fine = clamp(Math.round(320 / repeat), 2, 4);
    const threads = stage('threads', shape, () => traceThreads(depth, w, h, repeat, params.depthScale, fine));
    onProgress(0.3);

    // Everything but the object's own light and color goes into the paint.
    const { glow, depthColor, outline, outlineColor, ...art } = params;
    const { data, edges, down, near, far } = stage('paint', [art, job.patternVersion], () => {
        const lift = params.relief &&
            blur(depth, w, h, repeat * 0.05).map(v => v * params.relief * repeat * 1.5);
        return paintThreads(threads, params, { depth, mask: job.mask, w, h, lift, image: job.patternImage });
    });
    onProgress(0.7);

    // Everything the object adds to the pattern.
    let light = null, warmth = null;
    const tmp = {};
    for (const name of ['want', 'right', 'rightN', 'left', 'leftN'])
        tmp[name] = new Float32Array(w + 1);
    const weave = (target, hold) => {
        const out = new Float32Array(count);
        for (let y = 0; y < h; y++)
            weaveRow(target, w, hold, sepR, sepL, linkR, linkL, y * w, out, tmp);
        return out;
    };
    // Depth perception runs mostly on brightness, so light is held tightly to
    // the threads while color, which the eyes blend happily, is left looser.
    if (glow) light = weave(lightSurface(depth, w, h, repeat), 0.8);
    if (depthColor) warmth = weave(depth, 0.6);

    // How much of each thread sample is covered by a line.
    const lines = outline ? stage('lines', [art, job.patternVersion], () => {
        const mask = job.mask || depth.map(d => d > 0.02 ? 1 : 0);
        const traced = traceOutline(depth, mask, w, h, Math.max(2, repeat * 0.028));
        const own = lineThreads(continueLines(traced, w, h, repeat), depth, threads, params.depthScale);
        return edges.map((e, slot) => Math.max(e, own[slot / down | 0]));
    }) : null;
    const ink = parseColor(outlineColor);
    onProgress(0.75);

    // Compose, averaging the fine samples inside each pixel.
    const pixels = new Uint8ClampedArray(count * 4);
    const shine = (glow || 0) * 1.1, tint = depthColor * 0.75, { ids } = threads;
    const n = 255 / (fine * down);
    for (let y = 0, p = 0, f = 0; y < h; y++) {
        for (let x = 0; x < w; x++, p++) {
            let r = 0, g = 0, b = 0;
            for (let k = 0; k < fine; k++)
                for (let slot = ids[f++] * down, last = slot + down; slot < last; slot++) {
                    const q = slot * 3, a = lines ? lines[slot] * outline : 0;
                    r += data[q] + (ink[0] - data[q]) * a;
                    g += data[q + 1] + (ink[1] - data[q + 1]) * a;
                    b += data[q + 2] + (ink[2] - data[q + 2]) * a;
                }
            r *= n; g *= n; b *= n;

            if (warmth) {
                const m = clamp(warmth[p] * 1.5) * tint, k = tint * 0.5 * (1 - clamp(warmth[p] * 2.5));
                const lum = 0.3 * r + 0.59 * g + 0.11 * b;
                r += (near[0] * lum - r) * m; g += (near[1] * lum - g) * m; b += (near[2] * lum - b) * m;
                r += (far[0] * lum - r) * k;  g += (far[1] * lum - g) * k;  b += (far[2] * lum - b) * k;
            }
            if (light) {
                const gain = Math.exp(shine * light[p]);
                r *= gain; g *= gain; b *= gain;
            }
            const q = p * 4;
            pixels[q] = r; pixels[q + 1] = g; pixels[q + 2] = b; pixels[q + 3] = 255;
        }
    }
    return { pixels, width: w, height: h, repeat };
}
