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
//   3. threadRow       follow links into threads; findGaps marks where new ones start
//   4. bakeTile        paint one repeat of artwork (see patterns.js)
//   5. hideSplices     tuck the joins where they show least
//   6. weaveRow        spread the object's own light and color along threads
//   7. compose         put it all together, antialiased

import { bakeTile } from './patterns.js';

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

// Mark the pixels in a row that have no partner toward the center: background
// that only one eye can see, revealed beside something nearer. Returns the
// length of the central strip, which has no partners by definition. It is short
// of a full repeat when something near is at the center.
function findGaps(w, repeat, sepR, linkR, linkL, gap, offset) {
    const origin = (w - repeat) >> 1;
    const hasInner = (i) => linkR[offset + i] && i - sepR[offset + i] >= origin;
    let end = origin;
    while (end < w && !hasInner(end)) end++;
    for (let i = end; i < w; i++) gap[offset + i] = hasInner(i) ? 0 : 1;
    for (let i = 0; i < origin; i++) gap[offset + i] = linkL[offset + i] ? 0 : 1;
    return end - origin;
}

// Give every pixel in a row its artwork coordinate u, so that linked pixels
// differ by exactly one repeat and therefore show the same thing.
//
// The central strip shows the artwork untouched and everything else follows the
// links outward from it. Starting at the center means distortion caused by the
// object builds up half as far, and evenly on both sides.
//
// Classic methods fill gaps by smearing or recopying nearby pattern, and that is
// where false echoes come from: the copy repeats at the wrong distance and then
// propagates across the row. Here gaps start new threads with artwork from
// elsewhere in the tile (layer 1).
function threadRow(w, h, repeat, strip, sepR, sepL, gap, u, layer, offset) {
    const origin = (w - repeat) >> 1;
    const minFresh = repeat * 0.09, y = offset / w;

    const follow = (p, at, hop) => {
        const a = offset + Math.floor(at), t = at - Math.floor(at);
        const near = t < 0.5 ? a : a + 1;
        const slope = u[a + 1] - u[a];
        const joined = layer[a] === layer[a + 1] && slope > 0 && slope < 3;
        u[p] = (joined ? u[a] + slope * t : u[near]) + hop;
        layer[p] = layer[near];
    };
    // Average width of a gap over a few rows. Along a nearly level edge a gap can
    // be many pixels wide yet only one row tall, and that should count as thin.
    const thickness = (lo, hi) => {
        const REACH = 3, x0 = Math.max(0, lo - 2), x1 = Math.min(w - 1, hi + 2);
        const y0 = Math.max(0, y - REACH), y1 = Math.min(h - 1, y + REACH);
        let sum = 0;
        for (let row = y0 * w; row <= y1 * w; row += w)
            for (let x = x0; x <= x1; x++) sum += gap[row + x];
        return sum / (y1 - y0 + 1);
    };
    // Gaps too thin to hold artwork would show as stray lines, so they carry on
    // the pattern beside them, or above them if they run sideways.
    const reveal = (from, to, inner, step) => {
        const lo = Math.min(from, to - step), hi = Math.max(from, to - step);
        const fresh = thickness(lo, hi) >= minFresh, sideways = y > 0 && hi - lo > 2;
        for (let i = from; i !== to; i += step) {
            const p = offset + i;
            if (fresh) { u[p] = i - origin; layer[p] = 1; }
            else if (sideways) { u[p] = u[p - w]; layer[p] = layer[p - w]; }
            else { u[p] = u[offset + inner] + i - inner; layer[p] = layer[offset + inner]; }
        }
    };

    const end = origin + strip;
    for (let i = origin; i < end; i++) { u[offset + i] = i - origin; layer[offset + i] = 0; }
    for (let i = end; i < w;) {
        if (!gap[offset + i]) { follow(offset + i, i - sepR[offset + i], repeat); i++; continue; }
        const from = i;
        while (i < w && gap[offset + i]) i++;
        reveal(from, i, from - 1, 1);
    }
    for (let i = origin - 1; i >= 0;) {
        if (!gap[offset + i]) { follow(offset + i, i + sepL[offset + i], -repeat); i--; continue; }
        const from = i;
        while (i >= 0 && gap[offset + i]) i--;
        reveal(from, i, from + 1, -1);
    }
}

// Where the repeat is squeezed below full width, a slice of the artwork has to
// go. Rather than always chopping off the end, which leaves a hard edge in every
// repeat, find the winding path down the tile where the art on both sides of
// the missing slice matches best (image quilting, by dynamic programming).
function hideSplices({ data, tw, th }, repeat, strips) {
    const h = strips.length, scale = tw / repeat, REACH = 2;
    const from = new Int8Array(h * repeat), cuts = new Int32Array(h);
    let cost = new Float32Array(repeat), next = new Float32Array(repeat);
    for (let y = 0; y < h; y++) {
        const strip = Math.min(repeat, strips[y]), skip = repeat - strip;
        const row = Math.floor(y * scale) % th * tw;
        for (let x = 0; x < repeat; x++) {
            let best = Infinity, step = 0;
            for (let d = -REACH; d <= REACH; d++) {
                const c = cost[x + d] + Math.abs(d) * 0.01;
                if (c < best) { best = c; step = d; }
            }
            let miss = 1e3;
            if (x > 1 && x < strip) {
                const a = (row + Math.floor(x * scale)) * 3;
                const b = (row + Math.floor((x + skip) * scale)) * 3;
                miss = Math.abs(data[a] - data[b]) + Math.abs(data[a + 1] - data[b + 1]) +
                    Math.abs(data[a + 2] - data[b + 2]);
            }
            next[x] = best + miss;
            from[y * repeat + x] = step;
        }
        [cost, next] = [next, cost];
    }
    let x = cost.indexOf(cost.reduce((a, b) => Math.min(a, b)));
    for (let y = h; y--;) {
        cuts[y] = x;
        x = clamp(x + from[y * repeat + x], 0, repeat - 1);
    }
    return cuts;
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

export function renderStereogram(job, onProgress = () => {}) {
    const { width: w, height: h, params } = job;
    const count = w * h;
    const repeat = Math.round(w / params.repeatCount);

    const depth = conditionDepth(job.depth, w, h, params.invert);
    onProgress(0.05);

    const sepR = new Float32Array(count), sepL = new Float32Array(count);
    const linkR = new Uint8Array(count), linkL = new Uint8Array(count);
    const u = new Float32Array(count), layer = new Uint8Array(count), gap = new Uint8Array(count);
    const sep = new Float32Array(w), strips = new Int32Array(h);
    for (let y = 0; y < h; y++) {
        const offset = y * w;
        for (let x = 0; x < w; x++)
            sep[x] = separation(depth[offset + x], repeat, params.depthScale);
        linkRow(sep, w, sepR, sepL, linkR, linkL, offset);
        strips[y] = findGaps(w, repeat, sepR, linkR, linkL, gap, offset);
    }
    for (let y = 0; y < h; y++)
        threadRow(w, h, repeat, strips[y], sepR, sepL, gap, u, layer, y * w);
    onProgress(0.3);

    const tile = bakeTile(params, repeat, h, { depth, w, h, image: job.patternImage });
    onProgress(0.6);

    const cuts = hideSplices(tile, repeat, strips);

    // Everything the object adds to the pattern.
    let light = null, warmth = null, lift = null;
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
    // Displacement gets no slack at all: moving one eye's image up or down
    // relative to the other breaks fusion.
    if (params.glow) light = weave(lightSurface(depth, w, h, repeat), 0.8);
    if (params.depthColor) warmth = weave(depth, 0.6);
    if (params.relief)
        lift = weave(blur(depth, w, h, repeat * 0.05), 1);
    onProgress(0.75);

    // Compose. The tile is stored at `ss` samples per pixel and averaged over
    // each pixel's footprint, so compressed pattern doesn't alias.
    const pixels = new Uint8ClampedArray(count * 4);
    const { data, tw, th, ss, near, far } = tile;
    const across = 4, down = ss;
    const glow = params.glow * 1.1, tint = params.depthColor * 0.75;
    const liftScale = params.relief * repeat * 1.5 * ss;
    const wrapU = tw / repeat, freshShift = th >> 1;
    for (let y = 0, p = 0; y < h; y++) {
        // Artwork past the splice moves over by the missing slice. Samples beyond
        // the end of the strip came from left of its start and need no shift.
        const cut = cuts[y], skip = Math.max(0, repeat - strips[y]), end = strips[y] + 1.5;
        for (let x = 0; x < w; x++, p++) {
            // Slope of u on each side of the pixel, ignoring seams.
            const here = u[p];
            let before = x ? here - u[p - 1] : 1, after = x < w - 1 ? u[p + 1] - here : 1;
            const okBefore = before > 0 && before < 3 && x && layer[p] === layer[p - 1];
            const okAfter = after > 0 && after < 3 && x < w - 1 && layer[p] === layer[p + 1];
            if (!okBefore) before = okAfter ? after : 1;
            if (!okAfter) after = before;

            const shift = (layer[p] ? freshShift : 0) + (lift ? lift[p] * liftScale : 0);
            let r = 0, g = 0, b = 0;
            for (let k = 0; k < across; k++) {
                const o = (k + 0.5) / across - 0.5;
                let at = (here + o * (o < 0 ? before : after)) % repeat;
                if (at < 0) at += repeat;
                if (at >= cut && at < end && !layer[p]) at += skip;
                const tu = Math.floor(at * wrapU) % tw;
                for (let j = 0; j < down; j++) {
                    let tv = Math.floor(y * ss + j + shift) % th;
                    if (tv < 0) tv += th;
                    const q = (tv * tw + tu) * 3;
                    r += data[q]; g += data[q + 1]; b += data[q + 2];
                }
            }
            const n = 255 / (across * down);
            r *= n; g *= n; b *= n;

            if (warmth) {
                const m = clamp(warmth[p] * 1.5) * tint, k = tint * 0.5 * (1 - clamp(warmth[p] * 2.5));
                const lum = 0.3 * r + 0.59 * g + 0.11 * b;
                r += (near[0] * lum - r) * m; g += (near[1] * lum - g) * m; b += (near[2] * lum - b) * m;
                r += (far[0] * lum - r) * k;  g += (far[1] * lum - g) * k;  b += (far[2] * lum - b) * k;
            }
            if (light) {
                const gain = Math.exp(glow * light[p]);
                r *= gain; g *= gain; b *= gain;
            }
            const q = p * 4;
            pixels[q] = r; pixels[q + 1] = g; pixels[q + 2] = b; pixels[q + 3] = 255;
        }
    }
    onProgress(1);
    return { pixels, width: w, height: h, repeat };
}
