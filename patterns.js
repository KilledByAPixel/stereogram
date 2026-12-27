'use strict';

///////////////////////////////////////////////////////////////////////////////
// PATTERNS
//
// Artwork is painted onto threads (see engine.js): a color goes down at one spot
// in the picture and appears at every other copy of the threads it touches. Good
// stereogram art needs detail everywhere (flat areas carry no depth), no
// self-similarity within a repeat (lookalikes cause false matches), and a wide
// range of feature sizes.
//
// A "cloth" is the set of threads being painted. Each thread has `down` samples,
// stacked vertically within its pixel. `data` holds their colors, and `edges` how much
// each is covered by the outline of a shape.

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;
const mod = (a, b) => ((a % b) + b) % b;
const mix = (a, b, t) => a + (b - a) * t;
const hypot = (x, y) => Math.sqrt(x * x + y * y);  // Math.hypot is very slow
const smooth = (a, b, v) => { v = clamp((v - a) / (b - a)); return v * v * (3 - 2 * v); };

function shuffled(count, random) {
    const list = Uint32Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
        const j = random(i + 1) | 0, t = list[i];
        list[i] = list[j]; list[j] = t;
    }
    return list;
}

export function makeRandom(seed) {  // mulberry32
    let s = seed | 0;
    return (a = 1, b = 0) => {
        s = s + 0x6D2B79F5 | 0;
        let t = Math.imul(s ^ s >>> 15, 1 | s);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return b + (a - b) * ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

///////////////////////////////////////////////////////////////////////////////
// COLOR

// Dark to light, blended in OKLab so in-between colors stay clean.
export const PALETTES = {
    reef:    { name: 'Reef',         colors: ['#0b1d3a', '#0d5c75', '#12a594', '#f2c14e', '#f78154', '#fff3d6'] },
    ember:   { name: 'Ember',        colors: ['#1a0b2e', '#5c1a5e', '#b3245f', '#f0563d', '#fbb13c', '#fff1c9'] },
    jungle:  { name: 'Jungle',       colors: ['#0a1f14', '#14532d', '#3f8f3a', '#a3c644', '#f4d35e', '#f95738'] },
    orchid:  { name: 'Orchid',       colors: ['#1b1035', '#4a2a8a', '#8f4fc4', '#e86fb0', '#ffb3a7', '#fff0e0'] },
    glacier: { name: 'Glacier',      colors: ['#07162c', '#123f7a', '#2f7fc1', '#6cc5dd', '#c6ecec', '#ffffff'] },
    autumn:  { name: 'Autumn',       colors: ['#23110c', '#6b2316', '#b5471b', '#e08e2b', '#efc56a', '#7f9a4b'] },
    candy:   { name: 'Candy',        colors: ['#2b1b5a', '#e4327c', '#ff8a5b', '#ffd93d', '#4fd3c4', '#f7fff7'] },
    copper:  { name: 'Copper & Teal', colors: ['#101820', '#1f4e5f', '#3d9a9b', '#c56b3e', '#e9a66b', '#fbe8d3'] },
    festive: { name: 'Festive',      colors: ['#0b3d2e', '#17713f', '#3fa35b', '#f4d06f', '#e63946', '#a4121f'] },
    ink:     { name: 'Ink',          colors: ['#0c0c10', '#34343c', '#6f6f78', '#a9a8ab', '#dbd8d2', '#fbf8f1'] },
};

const toLinear = (c) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const toGamma = (c) => c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;

function rgbToLab(r, g, b) {
    r = toLinear(r); g = toLinear(g); b = toLinear(b);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
        0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
        1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
        0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
    ];
}
function labToRgb(L, a, b) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
    ].map(c => toGamma(clamp(c)));
}
const hexToLab = (hex) =>
    rgbToLab(...[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255));

const LUT_SIZE = 256;
function makePalette(params) {
    let labs;
    const preset = PALETTES[params.palette];
    if (preset) labs = preset.colors.map(hexToLab);
    else {
        // Random palette from the seed: dark to light with hue sweeping by
        // Hue Variance and one contrasting accent.
        const random = makeRandom(params.seed * 7919 + 17);
        const hue = random(Math.PI * 2);
        const sweep = random(2.6, 1.2) * params.hueVariance * (random() < 0.5 ? -1 : 1);
        const accent = 2 + (random(3) | 0);
        labs = [];
        for (let i = 0; i < 6; i++) {
            const t = i / 5;
            const a = hue + sweep * t + (i === accent ? 2.6 * Math.min(1, params.hueVariance) : 0);
            const chroma = 0.05 + 0.13 * Math.sin(Math.PI * (0.15 + 0.75 * t));
            labs.push([0.22 + 0.73 * t, chroma * Math.cos(a), chroma * Math.sin(a)]);
        }
    }
    const adjust = ([L, a, b]) => [
        clamp(0.6 + (L - 0.6) * params.contrast), a * params.saturation, b * params.saturation];
    labs = labs.map(adjust);
    const lut = new Float32Array((LUT_SIZE + 1) * 3);
    for (let i = 0; i <= LUT_SIZE; i++) {
        const at = i / LUT_SIZE * (labs.length - 1), k = Math.min(labs.length - 2, at | 0);
        lut.set(labToRgb(...labs[k].map((v, c) => mix(v, labs[k + 1][c], at - k))), i * 3);
    }
    // Tints for depth coloring, as color per unit of brightness.
    const tint = (hue) => {
        const c = labToRgb(0.72, Math.cos(hue) * 0.13 * params.saturation, Math.sin(hue) * 0.13 * params.saturation);
        const lum = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
        return c.map(v => v / lum);
    };
    return {
        lut,
        solid: (t) => { const i = Math.round(clamp(t) * LUT_SIZE) * 3; return [lut[i], lut[i + 1], lut[i + 2]]; },
        near: tint(1.05), far: tint(4.4),  // warm orange, cool blue
    };
}

///////////////////////////////////////////////////////////////////////////////
// NOISE

// Tileable gradient noise, roughly -1 to 1.
function makeNoise(seed) {
    const random = makeRandom(seed), table = new Uint16Array(1024);
    const gx = new Float32Array(512), gy = new Float32Array(512);
    for (let i = 0; i < 512; i++) {
        table[i] = i;
        const a = random(Math.PI * 2);
        gx[i] = Math.cos(a) * 1.5; gy[i] = Math.sin(a) * 1.5;
    }
    for (let i = 511; i > 0; i--) {
        const j = random(i + 1) | 0;
        [table[i], table[j]] = [table[j], table[i]];
    }
    for (let i = 0; i < 512; i++) table[i + 512] = table[i];
    return (x, y, nx, ny) => {
        const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
        const x0 = mod(xi, nx), x1 = x0 + 1 === nx ? 0 : x0 + 1;
        const y0 = mod(yi, ny), y1 = y0 + 1 === ny ? 0 : y0 + 1;
        const a = table[(x0 + table[y0 & 511]) & 1023], b = table[(x1 + table[y0 & 511]) & 1023];
        const c = table[(x0 + table[y1 & 511]) & 1023], d = table[(x1 + table[y1 & 511]) & 1023];
        const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
        return mix(
            mix(gx[a] * fx + gy[a] * fy, gx[b] * (fx - 1) + gy[b] * fy, u),
            mix(gx[c] * fx + gy[c] * (fy - 1), gx[d] * (fx - 1) + gy[d] * (fy - 1), u), v);
    };
}
function fbm(noise, x, y, nx, ny, octaves) {
    let sum = 0, gain = 0.6, f = 1;
    for (let i = 0; i < octaves; i++) {
        sum += gain * noise(x * f + i * 7, y * f + i * 3, nx * f, ny * f);
        gain *= 0.5; f *= 2;
    }
    return sum;
}

// Replace values by their rank, so every palette color gets equal area.
function equalize(field) {
    const bins = new Uint32Array(4097);
    let lo = Infinity, hi = -Infinity;
    for (const v of field) { if (v < lo) lo = v; if (v > hi) hi = v; }
    const scale = 4095 / (hi - lo || 1);
    for (const v of field) bins[((v - lo) * scale | 0) + 1]++;
    for (let i = 1; i < bins.length; i++) bins[i] += bins[i - 1];
    for (let i = 0; i < field.length; i++) {
        const at = (field[i] - lo) * scale, k = at | 0;
        field[i] = mix(bins[k], bins[k + 1], at - k) / field.length;
    }
    return field;
}

///////////////////////////////////////////////////////////////////////////////
// STAMP SHAPES

// Each returns [height, tone] at a point in the -1..1 square, or null outside.
// Height is lit to look solid, tone nudges the palette position.
const SHAPES = {
    leaves: (x, y) => {
        const width = 0.46 * (1 - x * x) * (1 - 0.35 * x);
        const v = Math.abs(y) / width;
        if (!(v < 1) || Math.abs(x) > 1) return null;
        const rib = Math.exp(-((y * 22) ** 2));
        const veins = Math.abs(((x * 5 - Math.abs(y) * 5) % 1 + 1) % 1 - 0.5) * 2;
        return [0.42 * Math.sqrt(1 - v * v * 0.9) - 0.1 * rib + 0.05 * veins, 0.14 * rib - 0.1 * v];
    },
    blossoms: (x, y) => {
        const r = hypot(x, y), a = Math.atan2(y, x);
        if (r < 0.24) return [0.45 + 0.4 * Math.sqrt(1 - (r / 0.24) ** 2), 0.5];
        const petal = Math.abs(Math.cos(a * 2.5)), edge = 0.5 + 0.5 * Math.sqrt(petal);
        if (r > edge) return null;
        const v = r / edge;
        return [0.5 * Math.sqrt(1 - v ** 4) * (0.35 + 0.65 * petal) + 0.2 * v, 0.16 * v - 0.2 * (1 - petal)];
    },
    gems: (x, y) => {
        const r2 = x * x + y * y;
        return r2 >= 1 ? null : [0.95 * Math.sqrt(1 - r2), -0.12 * r2];
    },
    stars: (x, y) => {
        const r = hypot(x, y), a = mod(Math.atan2(x, y) + Math.PI / 5, Math.PI * 0.4) - Math.PI / 5;
        const reach = 0.42 / (Math.cos(a) * 0.42 + Math.abs(Math.sin(a)) * 0.94);
        const v = r / reach;
        return v >= 1 ? null : [0.55 * (1 - v), 0.1 * (1 - v)];
    },
    snowflakes: (x, y) => {
        // A frosted disc with a raised six-armed crystal.
        const r = hypot(x, y);
        if (r >= 1) return null;
        const a = mod(Math.atan2(y, x) + Math.PI / 6, Math.PI / 3) - Math.PI / 6;
        const along = r * Math.cos(a), off = Math.abs(r * Math.sin(a));
        let d = along < 0.86 ? off - 0.055 : 1;
        for (const at of [0.34, 0.6]) {             // side branches at 60 degrees
            const p = (along - at) * 0.5 + off * 0.866;
            if (p > 0 && p < 0.27) d = Math.min(d, Math.abs((along - at) * 0.866 - off * 0.5) - 0.045);
        }
        const flake = 1 - smooth(-0.02, 0.03, d);
        return [0.35 * Math.sqrt(1 - r * r) + 0.12 * flake, -0.22 + 0.75 * flake];
    },
    fish: (x, y) => {
        // Swims left, with a forked tail, fins and a stripe or two.
        const bend = y - 0.06 * Math.sin(x * 3), t = (x + 0.95) / 1.35;
        const half = t > 0 && t < 1 ? 0.4 * Math.sin(Math.PI * t ** 0.75) ** 0.8 + 0.05 * t : 0;
        const eye = hypot(x + 0.62, y + 0.1);
        if (eye < 0.085) return [0.42, eye < 0.05 ? -0.9 : 0.6];
        if (half && Math.abs(bend) < half) {
            const v = bend / half, gill = Math.exp(-(((x + 0.36 - 0.12 * v * v) * 24) ** 2));
            const stripe = smooth(0.35, 0.65, 0.5 + 0.5 * Math.sin(x * 11 + 1.2));
            return [0.42 * Math.sqrt(1 - v * v * 0.92) - 0.05 * gill, 0.2 * v + (x > -0.3 ? 0.2 * stripe : 0)];
        }
        const along = (x - 0.3) / 0.62, flare = 0.08 + 0.42 * along;          // tail
        if (along > 0 && along < 0.72 + 0.28 * Math.abs(bend) / flare && Math.abs(bend) < flare)
            return [0.14 + 0.04 * Math.cos(bend * 40 / (0.4 + along)), -0.16];
        const top = -0.52 + 0.55 * (x + 0.05) ** 2;                            // back fin
        if (x > -0.35 && x < 0.32 && bend < 0 && bend > top) return [0.16 + 0.03 * Math.cos(x * 60), -0.2];
        return null;
    },
    hearts: (x, y) => {
        x *= 1.2; y = -y * 1.2 + 0.12;
        const k = x * x + y * y - 1, f = k * k * k - x * x * y * y * y * 1.35;
        return f >= 0 ? null : [0.5 * Math.sqrt(1 - Math.exp(f * 5)), 0.1 * y];
    },
};

// The box around everything above a level, and whether it fills the frame.
function findBounds(map, level, w, h) {
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++)
            if (map[p] > level) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
    return { x0, x1, y0, y1, full: x1 - x0 > w * 0.97 && y1 - y0 > h * 0.97 };
}

// Cut the hidden object out of its own depth map so it can be used as a stamp.
function subjectShape({ depth, mask, w, h }, invert) {
    // Stand it on nothing and the right way out, or its backdrop would be cut out with
    // it. When everything is marked as object, only the depth can tell them apart.
    if (mask && !findBounds(mask, 0.5, w, h).full)
        depth = depth.map((d, p) => !mask[p] ? 0 : invert ? 1 - d : d);
    let lo = 1, hi = 0;
    for (const d of depth) { if (d < lo) lo = d; if (d > hi) hi = d; }
    const floor = lo + (hi - lo) * 0.06;
    const { x0, x1, y0, y1, full } = findBounds(depth, floor, w, h);
    if (x1 <= x0 || y1 <= y0) return SHAPES.gems;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // A depth map that fills the frame has no outline, so cut a disc from it.
    const reach = full ? h / 2 : Math.max(x1 - x0, y1 - y0) / 2;
    const scale = 1 / (hi - lo || 1);
    return (x, y) => {
        if (full && x * x + y * y > 1) return null;
        const px = Math.round(cx + x * reach), py = Math.round(cy + y * reach);
        if (px < 0 || py < 0 || px >= w || py >= h) return null;
        const d = depth[py * w + px];
        return !full && d <= floor ? null : [(d - lo) * scale * 0.9, 0.18 * ((d - lo) * scale - 0.5)];
    };
}

// Shapes are baked into a grid once: [height, tone, slope across, slope down,
// distance to the edge] at each point of the -1..1 square, with a height of -1
// outside the shape.
const BAKED = 512, FIELDS_PER = 5;
function bakeShape(shape, radius) {
    const out = new Float32Array(BAKED * BAKED * FIELDS_PER), e = 0.7 / radius;
    for (let j = 0, q = 0; j < BAKED; j++)
        for (let i = 0; i < BAKED; i++, q += FIELDS_PER) {
            const x = (i + 0.5) * 2 / BAKED - 1, y = (j + 0.5) * 2 / BAKED - 1, hit = shape(x, y);
            if (!hit) { out[q] = -1; continue; }
            const across = shape(x + e, y), down = shape(x, y + e);
            out[q] = hit[0]; out[q + 1] = hit[1];
            out[q + 2] = ((across ? across[0] : -0.25) - hit[0]) / e;
            out[q + 3] = ((down ? down[0] : -0.25) - hit[0]) / e;
            out[q + 4] = 9;
        }
    // Distances spread in from outside, one sweep each way.
    const N = FIELDS_PER, row = BAKED * N, unit = 2 / BAKED;
    const from = (q, near, cost) => {
        const d = (out[near] === -1 || out[near] === undefined ? 0 : out[near + 4]) + cost * unit;
        if (d < out[q + 4]) out[q + 4] = d;
    };
    for (let q = 0; q < out.length; q += N)
        if (out[q] !== -1) { from(q, q - N, 1); from(q, q - row, 1); from(q, q - row - N, 1.41); from(q, q - row + N, 1.41); }
    for (let q = out.length - N; q >= 0; q -= N)
        if (out[q] !== -1) { from(q, q + N, 1); from(q, q + row, 1); from(q, q + row + N, 1.41); from(q, q + row - N, 1.41); }
    return out;
}

// Cover the threads with overlapping stamps, front to back, each lit and shadowed.
// Wherever the object's edge passes through one of a stamp's copies that copy gets
// cut, so the front layer looks for spots where every copy is whole and lets the
// edges fall between stamps.
function paintStamps(cloth, shape, base, random, palette, spin) {
    const { ids, roots, copy, count, W, w, h, fine, data, down, lift, maxLift, tears, edges, lineWidth } = cloth;
    const filled = new Uint8Array(count * down), owner = new Uint32Array(count * down), shadow = new Float32Array(count * down).fill(1);
    const baked = bakeShape(shape, base);
    let empty = count * down, stamps = 0, lastTone = random();
    const at = (x, y) => {
        const i = (x + 1) * BAKED / 2 | 0, j = (y + 1) * BAKED / 2 | 0;
        return x <= -1 || y <= -1 || i >= BAKED || j >= BAKED ? -1 : (j * BAKED + i) * FIELDS_PER;
    };

    const stamp = (cx, cy, radius, angle, shade) => {
        const cos = Math.cos(angle), sin = Math.sin(angle), scale = 1 / radius, number = ++stamps;
        // Keep consecutive colors apart.
        const tone = lastTone = (lastTone + random(0.62, 0.24)) % 1;
        const reach = radius * 1.42, FALL = 0.16;
        const y0 = Math.max(0, Math.floor(cy - reach - maxLift)), y1 = Math.min(h - 1, Math.ceil(cy + reach * 1.15));
        const x0 = Math.max(0, Math.floor((cx - reach) * fine)), x1 = Math.min(W - 1, Math.ceil((cx + reach * 1.1) * fine));
        const paint = (id, dx, above) => {
            for (let v = 0; v < down; v++) {
                const slot = id * down + v;
                if (filled[slot]) continue;
                const dy = (above + (v + 0.5) / down) * scale;
                const q = at(dx * cos + dy * sin, dy * cos - dx * sin);
                if (q < 0 || baked[q] < 0) {
                    // Shadow falls down and right onto whatever ends up behind.
                    for (let far = FALL; far > 0.05; far /= 2) {
                        const ox = dx - far * 0.7, oy = dy - far;
                        const o = at(ox * cos + oy * sin, oy * cos - ox * sin);
                        if (o >= 0 && baked[o] >= 0) shadow[slot] *= 0.8;
                    }
                    continue;
                }
                filled[slot] = 1; empty--; owner[slot] = number;
                edges[slot] = clamp(lineWidth + 0.5 - baked[q + 4] * radius);
                const gx = baked[q + 2] * cos - baked[q + 3] * sin, gy = baked[q + 2] * sin + baked[q + 3] * cos;
                const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
                const lit = Math.max(0, (0.5 * gx + 0.62 * gy + 0.6) * inv);
                const gloss = Math.max(0, (0.32 * gx + 0.4 * gy + 0.86) * inv) ** 24 * 0.4;
                const color = Math.round(clamp(0.16 + 0.72 * tone + baked[q + 1]) * LUT_SIZE) * 3;
                const dim = Math.max(0.35, shadow[slot]), gain = shade * dim * (0.42 + 0.85 * lit);
                for (let c = 0; c < 3; c++)
                    data[slot * 3 + c] = palette.lut[color + c] * gain + gloss * dim;
            }
        };
        for (let y = y0; y <= y1; y++)
            for (let x = x0, last = -9; x <= x1; x++) {
                const id = ids[y * W + x];
                if (id === last) continue;
                const above = y + (lift ? lift[id] : 0) - cy;
                if (above > reach * 1.15 || above < -reach - 1) { last = -9; continue; }
                const dx = ((x + 0.5) / fine - cx) * scale;
                // Where this copy is squeezed it skips threads, so paint those too.
                const skip = last < 0 ? 0 : id - last;
                if (skip > 1 && skip < 5) for (let k = last + 1; k < id; k++) paint(k, dx, above);
                if (skip < -1 && skip > -5) for (let k = last - 1; k > id; k--) paint(k, dx, above);
                paint(id, dx, above);
                last = id;
            }
    };
    const turn = () => spin ? random(Math.PI * 2) : random(0.5, -0.5);

    // How much of a spot is already covered.
    const covered = (cx, cy, radius) => {
        let n = 0;
        for (let j = -2; j <= 2; j++)
            for (let i = -2; i <= 2; i++) {
                const x = (cx + i * radius * 0.42) * fine | 0, y = Math.round(cy + j * radius * 0.42);
                n += x < 0 || y < 0 || x >= W || y >= h ? 0.5 : filled[ids[y * W + x] * down];
            }
        return n / 25;
    };
    const front = 1.1 * count / fine / (base * base);
    for (let n = 0; n < front; n++) {
        const radius = Math.max(2.5, base * random(1.15, 0.65));
        let best = Infinity, bx = 0, by = 0;
        for (let k = 0; k < 24; k++) {
            const x = random(w), y = random(h);
            const score = 3 * tears(x, y, radius * 0.8) + covered(x, y, radius);
            if (score < best) { best = score; bx = x; by = y; }
        }
        if (best < 0.8) stamp(bx, by + (lift ? lift[ids[(by | 0) * W + (bx * fine | 0)]] : 0), radius, turn(), 1.06 - 0.12 * n / front);
    }

    const order = shuffled(count, random);
    // Fill in behind, starting each stamp from a spot that is still bare.
    for (let pass = 0; pass < 4 && empty; pass++)
        for (const id of order) {
            if (!empty) break;
            if (filled[id * down]) continue;
            const p = pass & 1 ? roots[id] : copy[id], radius = Math.max(2.5, base * random(1.3, 0.8));
            const x = (p % W) / fine + random(0.6, -0.6) * radius;
            const y = (p / W | 0) + (lift ? lift[id] : 0) + random(0.6, -0.6) * radius;
            stamp(x, y, radius, turn(), 0.8);
        }
    // A stamp can miss the odd thread where its copy was squeezed. Give strays to
    // the stamp on both sides of them.
    for (let id = 0; id < count; id++) {
        const p = roots[id], x = p % W;
        if (x < 2 || x > W - 3) continue;
        for (let v = 0; v < down; v++) {
            const l = ids[p - 1] * down + v, r = ids[p + 1] * down + v, far = ids[p + 2] * down + v, slot = id * down + v;
            if (owner[l] !== owner[slot] && (owner[l] === owner[r] || owner[l] === owner[far])) {
                owner[slot] = owner[l]; edges[slot] = edges[l];
                for (let c = 0; c < 3; c++) data[slot * 3 + c] = data[l * 3 + c];
            }
        }
    }
    if (empty) {
        const back = palette.solid(0.04);
        for (let slot = 0; slot < filled.length; slot++) if (!filled[slot]) data.set(back, slot * 3);
    }
}

///////////////////////////////////////////////////////////////////////////////
// PAINTERS

// Smooth fields, laid over the threads and then colored. Each returns the value at
// a point of the tile, given in cells, which wraps every nx by ny of them.
const FIELDS = {
    // Liquid folds: noise bent by noise bent by noise.
    silk: { size: 5, emboss: 0.9, cycles: 2, value(noise, x, y, nx, ny) {
        const a = fbm(noise, x, y, nx, ny, 2), b = fbm(noise, x + 11.3, y + 5.7, nx, ny, 2);
        const c = fbm(noise, x + 1.3 * a, y + 1.3 * b, nx, ny, 3);
        const d = fbm(noise, x + b + 4, y + c + 9, nx, ny, 3);
        return fbm(noise, x + 1.1 * c, y + 1.1 * d, nx, ny, 4);
    } },
    gradient: { size: 1, emboss: 0.3, cycles: 1, value: (noise, x, y, nx, ny) => fbm(noise, x, y, nx, ny, 3) },
    warped: { size: 1.7, emboss: 0.4, cycles: 3, value: (noise, x, y, nx, ny) =>
        noise(x + 9, y + 2.5 * noise(x, y, nx, ny), nx, ny) },
};

function paintField(cloth, { size, emboss, cycles, value }, params, palette) {
    const { data, ids, roots, count, W, h, fine, repeat, origin, ends, down, cell, lift, near, edges, lineWidth } = cloth;
    const noise = makeNoise(params.seed + 1);
    const nx = Math.max(1, Math.round(params.textureScale / size)), unit = repeat / nx;
    const ny = Math.max(1, Math.ceil(h / unit)), field = new Float32Array(count);
    for (let id = 0; id < count; id++) {
        // Threads that start beside the object take artwork from elsewhere.
        const x = roots[id] % W, y = roots[id] / W | 0, fresh = x < origin || x >= ends[y];
        field[id] = value(noise, (x + 0.5 - origin) / fine / unit,
            (y + 0.5 + (lift ? lift[id] : 0)) / unit + (fresh ? ny / 2 | 0 : 0), nx, ny);
        // A squeezed repeat also has a join where its end meets its start.
        if (!fresh && repeat * fine - (ends[y] - origin) > fine) {
            const t = 1 - Math.min(x - origin, ends[y] - 1 - x) / (repeat * fine * 0.03);
            if (t > near[id]) near[id] = t;
        }
    }
    mend(cloth, equalize(field));
    emboss *= cell;
    for (let id = 0; id < count; id++) {
        const p = roots[id], v = field[id], step = p % W < W - fine ? fine : -fine;
        const right = field[ids[p + step]], below = p + W < W * h ? field[ids[p + W]] : v;
        const slope = (right - v) * Math.sign(step) * 0.6 + (below - v) * 0.8;
        const gain = 1 + clamp(slope * emboss, -0.5, 0.6), steep = hypot(right - v, below - v) || 1;
        for (let k = 0; k < down; k++) {
            const part = Math.abs(below - v) < 0.2 ? mix(v, below, (k + 0.5) / down - 0.5) : v;
            const at = Math.abs(((part * cycles) % 2 + 2) % 2 - 1);  // back and forth
            // Contour lines, all the same width however steep the field is.
            const level = part * cycles * 2, off = Math.abs(level - Math.round(level)) / (cycles * 2);
            edges[id * down + k] = 0.7 * clamp(lineWidth / 2 + 0.5 - off / steep);
            const i = Math.round((1 - at) * LUT_SIZE) * 3, q = (id * down + k) * 3;
            for (let c = 0; c < 3; c++) data[q + c] = palette.lut[i + c] * gain;
        }
    }
}

// Where the object's edge puts two unrelated threads side by side the field jumps.
// Relax the threads near a jump toward their neighbors in every copy, coarse steps
// first, so that the cut becomes a smooth blend.
function mend({ ids, count, W, h, fine, repeat, near }, field) {
    const spots = [];
    for (let p = 0; p < ids.length; p++) if (near[ids[p]] > 0) spots.push(p);
    const sum = new Float32Array(count), n = new Float32Array(count);
    for (let step = Math.max(2, repeat * 0.025); step >= 1; step *= 0.75) {
        const rows = Math.round(step), across = rows * fine;
        sum.fill(0); n.fill(0);
        for (const p of spots) {
            const id = ids[p], x = p % W, y = p / W | 0;
            if (x >= across) { sum[id] += field[ids[p - across]]; n[id]++; }
            if (x < W - across) { sum[id] += field[ids[p + across]]; n[id]++; }
            if (y >= rows) { sum[id] += field[ids[p - rows * W]]; n[id]++; }
            if (y < h - rows) { sum[id] += field[ids[p + rows * W]]; n[id]++; }
        }
        for (let id = 0; id < count; id++)
            if (n[id]) field[id] += (sum[id] / n[id] - field[id]) * near[id];
    }
    return field;
}

// Stained glass: shaded cells with dark leading between them.
function paintMosaic(cloth, palette, random) {
    const { ids, copy, count, W, h, fine, data, down, cell, edges } = cloth, slots = count * down;
    const d1 = new Float32Array(slots).fill(1e9), d2 = new Float32Array(slots).fill(1e9);
    const v1 = new Float32Array(slots * 2), v2 = new Float32Array(slots * 2), owner = new Int32Array(slots);
    const sites = [], reach = cell * 2.1;
    // Every thread ends up near a site, and no two sites are too close.
    for (const id of shuffled(count, random)) {
        if (d1[id * down] < 0.6) continue;
        const site = sites.push([random(), random(Math.PI * 2)]) - 1;
        const cx = (copy[id] % W + 0.5) / fine, cy = (copy[id] / W | 0) + 0.5;
        const x0 = Math.max(0, Math.ceil((cx - reach) * fine)), x1 = Math.min(W - 1, (cx + reach) * fine);
        for (let y = Math.max(0, Math.ceil(cy - reach)); y <= Math.min(h - 1, cy + reach); y++)
            for (let x = x0, last = -1; x <= x1; x++) {
                const thread = ids[y * W + x];
                if (thread === last) continue;
                last = thread;
                for (let v = 0; v < down; v++) {
                    const s = thread * down + v;
                    const dx = (cx - (x + 0.5) / fine) / cell, dy = (cy - y - (v + 0.5) / down) / cell, d = dx * dx + dy * dy;
                    if (d < d1[s]) {
                        if (owner[s] !== site || d1[s] > 1e8) { d2[s] = d1[s]; v2[s * 2] = v1[s * 2]; v2[s * 2 + 1] = v1[s * 2 + 1]; }
                        d1[s] = d; v1[s * 2] = dx; v1[s * 2 + 1] = dy; owner[s] = site;
                    } else if (d < d2[s] && owner[s] !== site) { d2[s] = d; v2[s * 2] = dx; v2[s * 2 + 1] = dy; }
                }
            }
    }
    for (let s = 0; s < slots; s++) {
        // True distance to the shared edge gives even leading.
        const [tone, turn] = sites[owner[s]], vx = v1[s * 2], vy = v1[s * 2 + 1];
        const ex = v2[s * 2] - vx, ey = v2[s * 2 + 1] - vy, len = hypot(ex, ey) || 1;
        const edge = d2[s] > 1e8 ? 1 : (d2[s] - d1[s]) / (2 * len);
        edges[s] = 1 - smooth(0.05, 0.11, edge);
        const bevel = 1 - smooth(0.04, 0.3, edge);
        const lit = 1 - bevel * 0.55 * (ex * 0.6 + ey * 0.8) / len;
        const sheen = 0.12 * Math.sin((vx * Math.cos(turn) + vy * Math.sin(turn)) * 7);
        const gain = (0.92 * lit + sheen) * mix(0.12, 1, smooth(0.02, 0.09, edge));
        const at = Math.round(clamp(0.12 + 0.88 * tone) * LUT_SIZE) * 3;
        for (let c = 0; c < 3; c++) data[s * 3 + c] = palette.lut[at + c] * gain;
    }
}

///////////////////////////////////////////////////////////////////////////////
// TILES

// Styles that have to stay a regular grid, and uploaded images, are painted into
// one repeat of artwork that wraps both ways, then laid over the threads.
const TILES = {
    pixelated(tile, params, palette, random) {
        const { data, tw, th, nx, ny } = tile, field = new Float32Array(nx * ny);
        for (let k = 0; k < field.length; k++) field[k] = random();
        // Blend in a soft copy so neighbors cluster into larger shapes.
        const soft = field.map((v, k) => {
            const x = k % nx, y = k / nx | 0;
            let sum = 0;
            for (let j = -1; j <= 1; j++)
                for (let i = -1; i <= 1; i++) sum += field[mod(y + j, ny) * nx + mod(x + i, nx)];
            return v * 0.35 + sum / 9;
        });
        equalize(soft);
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++)
                data.set(palette.solid(soft[(y * ny / th | 0) * nx + (x * nx / tw | 0)]), p * 3);
    },
    // Black and white dots, high-passed so they never clump.
    dots(tile, params, palette, random) {
        const { data, tw, th } = tile;
        const nx = Math.min(tw, Math.round(params.textureScale * 3)), ny = Math.max(4, Math.round(th * nx / tw));
        const white = Float32Array.from({ length: nx * ny }, () => random());
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++) {
                const X = x * nx / tw | 0, Y = y * ny / th | 0;
                let sum = 0;
                for (let j = -1; j <= 1; j++)
                    for (let i = -1; i <= 1; i++)
                        sum += white[mod(Y + j, ny) * nx + mod(X + i, nx)];
                const v = white[Y * nx + X] - sum / 9 > 0.08 ? 1 : 0;
                data[p * 3] = data[p * 3 + 1] = data[p * 3 + 2] = v;
            }
    },
    checkerboard(tile) {
        const { data, tw, th, nx, ny } = tile, cx = Math.max(2, Math.round(nx / 8) * 2), cy = Math.max(2, Math.round(ny * cx / nx / 2) * 2);
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++) {
                const v = ((x * cx / tw | 0) ^ (y * cy / th | 0)) & 1;
                data[p * 3] = data[p * 3 + 1] = data[p * 3 + 2] = v;
            }
    },
};

// Fit an uploaded image across one repeat, averaging so it stays clean when
// shrunk, and repeating it down the tile.
function paintImage(tile, { data: source, width, height }) {
    const { data, tw, th } = tile, scale = width / tw;
    const n = clamp(Math.ceil(scale), 1, 8);
    for (let y = 0, p = 0; y < th; y++)
        for (let x = 0; x < tw; x++, p++)
            for (let k = 0; k < n * n; k++) {
                const sx = Math.min(width - 1, (x + (k % n + 0.5) / n) * scale | 0);
                const sy = ((y + ((k / n | 0) + 0.5) / n) * scale | 0) % height;
                const q = (sy * width + sx) * 4;
                for (let c = 0; c < 3; c++) data[p * 3 + c] += source[q + c] / 255 / (n * n);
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

// Lay a tile over the threads. Threads that start beside the object take artwork
// from half way down the tile, so they don't repeat what is next to them.
function layTile(cloth, tile, cuts) {
    const { data, roots, count, W, fine, repeat, origin, ends, down } = cloth, { tw, th } = tile;
    const scale = tw / repeat;
    for (let id = 0; id < count; id++) {
        const p = roots[id], x = p % W, y = p / W | 0, fresh = x < origin || x >= ends[y];
        let at = (x + 0.5 - origin) / fine;
        if (!fresh && at >= cuts[y]) at += Math.max(0, repeat - (ends[y] - origin) / fine);
        const tu = mod(Math.floor(at * scale), tw);
        for (let v = 0; v < down; v++) {
            const tv = mod(Math.floor((y + (cloth.lift ? cloth.lift[id] : 0) + (v + 0.5) / down) * scale) + (fresh ? th >> 1 : 0), th);
            const q = (tv * tw + tu) * 3, s = (id * down + v) * 3;
            data[s] = tile.data[q]; data[s + 1] = tile.data[q + 1]; data[s + 2] = tile.data[q + 2];
        }
    }
}

// Fine brightness texture so even smooth areas give the eyes something to lock
// onto. High-passed: it reads as canvas grain, not as blotches.
function addGrain({ data, roots, count, W, w, h, fine, down }, amount, random) {
    const SIZE = 1.6, nx = Math.ceil(w / SIZE) + 2, ny = Math.ceil(h / SIZE) + 2;
    const white = Float32Array.from({ length: nx * ny }, () => random());
    for (let id = 0; id < count; id++) {
        const x = roots[id] % W / fine / SIZE, y = roots[id] / W | 0;
        for (let v = 0; v < down; v++) {
            const k = ((y + (v + 0.5) / down) / SIZE + 1 | 0) * nx + (x + 1 | 0), q = (id * down + v) * 3;
            const g = amount * (white[k] - (white[k - 1] + white[k + 1] + white[k - nx] + white[k + nx]) / 4);
            for (let c = 0; c < 3; c++) data[q + c] = data[q + c] * (1 + g) + g * 0.12;
        }
    }
}

///////////////////////////////////////////////////////////////////////////////
// PAINTING

// Mark the threads whose neighbors change from one copy to the next, because the
// object's edge runs between them somewhere.
//   near[id]:       1 right at such a tear, fading to 0 further away
//   tears(x, y, r): share of torn threads around a spot in the picture
function findTears({ ids, roots, W, w, h, fine, repeat, count }) {
    const torn = new Uint8Array(count), P = repeat * fine;
    const rootX = new Int32Array(count);
    for (let id = 0; id < count; id++) rootX[id] = roots[id] % W;
    const apart = (a, b, limit) => {
        const d = Math.abs(rootX[a] - rootX[b]);
        return d > limit && Math.abs(P - d) > limit * 3;
    };
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < W; x++, p++) {
            const id = ids[p], r = roots[id];
            if (r === p) continue;
            if (x < W - 1 && rootX[id] < W - 1 && apart(ids[p + 1], ids[r + 1], fine)) torn[id] = torn[ids[p + 1]] = 1;
            if (y < h - 1 && apart(ids[p + W], ids[r + W], fine * 1.5)) torn[id] = torn[ids[p + W]] = 1;
        }
    const sums = new Float32Array((w + 1) * (h + 1)), S = w + 1;
    for (let y = 0; y < h; y++)
        for (let x = 0, sum = 0; x < w; x++) {
            sum += torn[ids[y * W + x * fine]];
            sums[(y + 1) * S + x + 1] = sums[y * S + x + 1] + sum;
        }
    const tears = (cx, cy, r) => {
        const x0 = clamp(Math.round(cx - r), 0, w), x1 = clamp(Math.round(cx + r), 0, w);
        const y0 = clamp(Math.round(cy - r), 0, h), y1 = clamp(Math.round(cy + r), 0, h);
        const n = (x1 - x0) * (y1 - y0);
        return n ? (sums[y1 * S + x1] - sums[y0 * S + x1] - sums[y1 * S + x0] + sums[y0 * S + x0]) / n : 1;
    };
    const near = new Float32Array(count), reach = Math.max(1.5, repeat * 0.018);
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
            const t = Math.min(1, tears(x + 0.5, y + 0.5, reach) * 2);
            for (let k = 0; k < fine; k++) {
                const id = ids[y * W + x * fine + k];
                if (t > near[id]) near[id] = t;
            }
        }
    return { tears, near };
}

export function paintThreads(threads, params, subject) {
    const { ids, count, W, h, fine, repeat, origin, ends } = threads, { pattern } = params;
    const down = 2, cell = repeat / params.textureScale;  // pixels per feature
    const data = new Float32Array(count * down * 3);
    const random = makeRandom(params.seed * 31 + 5), palette = makePalette(params);

    // Pick one copy of each thread at random, and average the relief along it.
    const copy = new Int32Array(count), length = new Uint16Array(count);
    const lift = subject.lift && new Float32Array(count);
    for (let p = 0; p < ids.length; p++) {
        const id = ids[p];
        if (random(++length[id]) < 1) copy[id] = p;
        if (lift) lift[id] += subject.lift[(p / W | 0) * subject.w + (p % W / fine | 0)];
    }
    let maxLift = 0;
    if (lift) for (let id = 0; id < count; id++) maxLift = Math.max(maxLift, lift[id] /= length[id]);

    const edges = new Float32Array(count * down), lineWidth = Math.max(0.8, repeat * 0.009);
    const cloth = { ...threads, data, edges, lineWidth, down, copy, lift, maxLift, cell };
    if (TILES[pattern] || pattern === 'custom') {
        const nx = Math.max(2, Math.round(params.textureScale)), ny = Math.max(2, Math.ceil(h * nx / repeat));
        const tw = repeat * fine, th = Math.round(ny * tw / nx);
        const tile = { data: new Float32Array(tw * th * 3), tw, th, nx, ny };
        if (pattern === 'custom') paintImage(tile, subject.image);
        else TILES[pattern](tile, params, palette, random);
        layTile(cloth, tile, hideSplices(tile, repeat, Array.from(ends, end => Math.round((end - origin) / fine))));
    } else {
        Object.assign(cloth, findTears(threads));
        if (pattern === 'subject' || SHAPES[pattern])
            paintStamps(cloth, pattern === 'subject' ? subjectShape(subject, params.invert) : SHAPES[pattern],
                cell * 1.7 * (pattern === 'subject' ? 1.25 : ['hearts', 'snowflakes', 'fish'].includes(pattern) ? 1.2 : 1),
                random, palette, !['subject', 'hearts', 'fish'].includes(pattern));
        else if (pattern === 'mosaic') paintMosaic(cloth, palette, random);
        else paintField(cloth, FIELDS[pattern] || FIELDS.silk, params, palette);
    }
    if (params.grain && pattern !== 'dots' && pattern !== 'checkerboard') addGrain(cloth, params.grain, random);
    return { data, edges, down, near: palette.near, far: palette.far };
}
