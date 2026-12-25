'use strict';

///////////////////////////////////////////////////////////////////////////////
// PATTERNS
//
// Each pattern paints one repeat of artwork into a tile that wraps both ways.
// Good stereogram art needs detail everywhere (flat areas carry no depth), no
// self-similarity within a repeat (lookalikes cause false matches), and a wide
// range of feature sizes.

const clamp = (v, min=0, max=1) => v < min ? min : v > max ? max : v;
const mod = (a, b) => ((a % b) + b) % b;
const mix = (a, b, t) => a + (b - a) * t;
const hypot = (x, y) => Math.sqrt(x * x + y * y);  // Math.hypot is very slow
const smooth = (a, b, v) => { v = clamp((v - a) / (b - a)); return v * v * (3 - 2 * v); };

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
    hearts: (x, y) => {
        x *= 1.2; y = -y * 1.2 + 0.12;
        const k = x * x + y * y - 1, f = k * k * k - x * x * y * y * y * 1.35;
        return f >= 0 ? null : [0.5 * Math.sqrt(1 - Math.exp(f * 5)), 0.1 * y];
    },
};

// Cut the hidden object out of its own depth map so it can be used as a stamp.
function subjectShape({ depth, w, h }) {
    let lo = 1, hi = 0;
    for (const d of depth) { if (d < lo) lo = d; if (d > hi) hi = d; }
    const floor = lo + (hi - lo) * 0.06;
    let x0 = w, x1 = -1, y0 = h, y1 = -1;
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++)
            if (depth[p] > floor) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
    if (x1 <= x0 || y1 <= y0) return SHAPES.gems;
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    // A depth map that fills the frame has no outline, so cut a disc from it.
    const full = x1 - x0 > w * 0.97 && y1 - y0 > h * 0.97;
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

// Cover the tile with overlapping stamps, front to back, each lit and shadowed.
function paintStamps(tile, shape, cell, random, palette, spin) {
    const { data, tw, th } = tile;
    const filled = new Uint8Array(tw * th);
    let empty = tw * th;
    // Draw big stamps last (at the back) so small ones stay visible on top.
    const base = cell * 1.7, attempts = 60 * tw * th / (base * base);
    let lastTone = 0;
    for (let n = 0; n < attempts && empty > 0; n++) {
        const late = clamp(n / (attempts * 0.12));
        const radius = Math.max(2.5, base * mix(random(1, 0.5), random(1.5, 0.9), late));
        const cx = random(tw), cy = random(th);
        const angle = spin ? random(Math.PI * 2) : random(0.5, -0.5);
        const ca = Math.cos(angle) / radius, sa = Math.sin(angle) / radius;
        // Keep consecutive colors apart, and let deeper stamps sit darker.
        const tone = lastTone = (lastTone + random(0.62, 0.24)) % 1;
        const shade = mix(1.06, 0.62, late);
        const reach = Math.ceil(radius * 1.42), e = 0.7 / radius;
        for (let dy = -reach; dy <= reach; dy++) {
            const row = mod(Math.floor(cy) + dy, th) * tw;
            for (let dx = -reach; dx <= reach; dx++) {
                const p = row + mod(Math.floor(cx) + dx, tw);
                if (filled[p]) continue;
                const x = dx * ca + dy * sa, y = dy * ca - dx * sa;
                if (x < -1 || x > 1 || y < -1 || y > 1) continue;
                const hit = shape(x, y);
                if (!hit) continue;
                filled[p] = 1; empty--;
                // Slope in tile space, by stepping along tile axes.
                const hx = shape(x + ca * radius * e, y - sa * radius * e);
                const hy = shape(x + sa * radius * e, y + ca * radius * e);
                const gx = ((hx ? hx[0] : -0.25) - hit[0]) / e, gy = ((hy ? hy[0] : -0.25) - hit[0]) / e;
                const inv = 1 / Math.sqrt(1 + gx * gx + gy * gy);
                const lit = (0.5 * gx + 0.62 * gy + 0.6) * inv;
                const gloss = Math.max(0, (0.32 * gx + 0.4 * gy + 0.86) * inv) ** 24 * 0.4;
                const at = Math.round(clamp(0.16 + 0.72 * tone + hit[1]) * LUT_SIZE) * 3;
                const gain = shade * (0.42 + 0.85 * Math.max(0, lit));
                for (let c = 0; c < 3; c++)
                    data[p * 3 + c] = palette.lut[at + c] * gain + gloss;
            }
        }
    }
    if (empty > 0) {
        const back = palette.solid(0.04);
        for (let p = 0; p < tw * th; p++)
            if (!filled[p]) data.set(back, p * 3);
    }
}

///////////////////////////////////////////////////////////////////////////////
// PAINTERS

// Color a scalar field through the palette, embossed as if it were a surface.
function paintField(tile, field, palette, emboss, cycles) {
    const { data, tw, th } = tile;
    for (let y = 0, p = 0; y < th; y++) {
        const down = (y + 1 === th ? 0 : y + 1) * tw;
        for (let x = 0; x < tw; x++, p++) {
            const v = field[p];
            const slope = (field[y * tw + (x + 1 === tw ? 0 : x + 1)] - v) * 0.6 + (field[down + x] - v) * 0.8;
            const gain = 1 + clamp(slope * emboss, -0.5, 0.6);
            const at = Math.abs(((v * cycles) % 2 + 2) % 2 - 1);  // back and forth
            const i = Math.round((1 - at) * LUT_SIZE) * 3;
            for (let c = 0; c < 3; c++) data[p * 3 + c] = palette.lut[i + c] * gain;
        }
    }
}

const PAINTERS = {
    // Liquid folds: noise bent by noise bent by noise.
    silk(tile, params, palette, random) {
        const { tw, th, nx, ny } = tile, noise = makeNoise(params.seed + 1);
        const fx = Math.max(1, Math.round(nx / 5)), fy = Math.max(1, Math.round(ny / 5));
        const field = new Float32Array(tw * th);
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++) {
                const X = x / tw * fx, Y = y / th * fy;
                const a = fbm(noise, X, Y, fx, fy, 2), b = fbm(noise, X + 11.3, Y + 5.7, fx, fy, 2);
                const c = fbm(noise, X + 1.3 * a, Y + 1.3 * b, fx, fy, 3);
                const d = fbm(noise, X + b + 4, Y + c + 9, fx, fy, 3);
                field[p] = fbm(noise, X + 1.1 * c, Y + 1.1 * d, fx, fy, 4);
            }
        paintField(tile, equalize(field), palette, 9 * tile.ss * tile.cell / 10, 2);
    },
    // Stained glass: shaded cells with dark leading between them.
    mosaic(tile, params, palette, random) {
        const { data, tw, th, nx, ny } = tile, cells = [];
        for (let i = 0; i < nx * ny; i++)
            cells.push([random(0.95, 0.05), random(0.95, 0.05), random(), random(Math.PI * 2)]);
        const sx = nx / tw, sy = ny / th;
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++) {
                const X = x * sx, Y = y * sy, xi = X | 0, yi = Y | 0;
                let d1 = 1e9, d2 = 1e9, vx = 0, vy = 0, wx = 0, wy = 0, cell = null;
                for (let j = -2; j <= 2; j++)
                    for (let i = -2; i <= 2; i++) {
                        const q = cells[mod(yi + j, ny) * nx + mod(xi + i, nx)];
                        const dx = xi + i + q[0] - X, dy = yi + j + q[1] - Y, d = dx * dx + dy * dy;
                        if (d < d1) { d2 = d1; wx = vx; wy = vy; d1 = d; vx = dx; vy = dy; cell = q; }
                        else if (d < d2) { d2 = d; wx = dx; wy = dy; }
                    }
                // True distance to the shared edge gives even leading.
                const ex = wx - vx, ey = wy - vy, len = hypot(ex, ey) || 1;
                const edge = (d2 - d1) / (2 * len);
                const bevel = 1 - smooth(0.04, 0.3, edge);
                const lit = 1 - bevel * 0.55 * (ex * 0.6 + ey * 0.8) / len;
                const sheen = 0.12 * Math.sin((vx * Math.cos(cell[3]) + vy * Math.sin(cell[3])) * 7);
                const gain = (0.92 * lit + sheen) * mix(0.12, 1, smooth(0.02, 0.09, edge));
                const at = Math.round(clamp(0.12 + 0.88 * cell[2]) * LUT_SIZE) * 3;
                for (let c = 0; c < 3; c++) data[p * 3 + c] = palette.lut[at + c] * gain;
            }
    },
    gradient(tile, params, palette) {
        const { tw, th, nx, ny } = tile, noise = makeNoise(params.seed + 1);
        const field = new Float32Array(tw * th);
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++)
                field[p] = fbm(noise, x / tw * nx, y / th * ny, nx, ny, 3);
        paintField(tile, equalize(field), palette, 3 * tile.ss * tile.cell / 10, 1);
    },
    warped(tile, params, palette) {
        const { tw, th, nx, ny } = tile, noise = makeNoise(params.seed + 1);
        const field = new Float32Array(tw * th);
        const fx = Math.max(1, Math.round(nx * 0.6)), fy = Math.max(1, Math.round(ny * 0.6));
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++) {
                const X = x / tw * fx, Y = y / th * fy;
                field[p] = noise(X + 9, Y + 2.5 * noise(X, Y, fx, fy), fx, fy);
            }
        paintField(tile, equalize(field), palette, 4 * tile.ss * tile.cell / 10, 3);
    },
    pixelated(tile, params, palette, random) {
        const { data, tw, th, nx, ny } = tile, noise = makeNoise(params.seed + 1);
        const field = new Float32Array(nx * ny);
        const fx = Math.max(1, nx >> 2), fy = Math.max(1, ny >> 2);
        for (let y = 0, p = 0; y < ny; y++)
            for (let x = 0; x < nx; x++, p++)
                field[p] = fbm(noise, x / nx * fx, y / ny * fy, fx, fy, 2) + random(0.45, -0.45);
        equalize(field);
        for (let y = 0, p = 0; y < th; y++)
            for (let x = 0; x < tw; x++, p++)
                data.set(palette.solid(field[(y * ny / th | 0) * nx + (x * nx / tw | 0)]), p * 3);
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

// Fine brightness texture so even smooth areas give the eyes something to lock
// onto. High-passed: it reads as canvas grain, not as blotches.
function addGrain(tile, amount, random) {
    const { data, tw, th, ss } = tile;
    const nx = Math.round(tw / (1.6 * ss)), ny = Math.round(th / (1.6 * ss));
    const white = Float32Array.from({ length: nx * ny }, () => random());
    for (let y = 0, p = 0; y < th; y++) {
        const Y = y * ny / th | 0, up = (Y ? Y - 1 : ny - 1) * nx, dn = (Y + 1 === ny ? 0 : Y + 1) * nx;
        for (let x = 0; x < tw; x++, p++) {
            const X = x * nx / tw | 0;
            const around = white[up + X] + white[dn + X] +
                white[Y * nx + (X ? X - 1 : nx - 1)] + white[Y * nx + (X + 1 === nx ? 0 : X + 1)];
            const g = amount * (white[Y * nx + X] - around / 4);
            for (let c = 0; c < 3; c++) data[p * 3 + c] = data[p * 3 + c] * (1 + g) + g * 0.12;
        }
    }
}

///////////////////////////////////////////////////////////////////////////////

export function bakeTile(params, repeat, height, subject) {
    const ss = repeat > 200 ? 1 : 2;
    const nx = Math.max(2, Math.round(params.textureScale));
    const cell = repeat / nx;                              // pixels per feature
    const ny = Math.max(2, Math.ceil(height / cell));
    const tw = repeat * ss, th = Math.round(ny * cell * ss);
    const tile = { data: new Float32Array(tw * th * 3), tw, th, ss, nx, ny, cell };
    const random = makeRandom(params.seed * 31 + 5), palette = makePalette(params);

    const { pattern } = params;
    if (pattern === 'custom') paintImage(tile, subject.image);
    else if (pattern === 'subject' || SHAPES[pattern])
        paintStamps(tile, pattern === 'subject' ? subjectShape(subject) : SHAPES[pattern],
            cell * ss * (pattern === 'subject' ? 1.5 : ['hearts', 'snowflakes'].includes(pattern) ? 1.3 : 1), random, palette,
            pattern !== 'subject' && pattern !== 'hearts');
    else (PAINTERS[pattern] || PAINTERS.silk)(tile, params, palette, random);

    if (params.grain && pattern !== 'dots' && pattern !== 'checkerboard')
        addGrain(tile, params.grain, random);
    return Object.assign(tile, { near: palette.near, far: palette.far });
}
