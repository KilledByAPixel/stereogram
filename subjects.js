'use strict';

///////////////////////////////////////////////////////////////////////////////
// SUBJECTS
//
// Built-in objects, modeled as distance fields and ray marched straight to a
// depth map at whatever size is needed, so silhouettes are always sharp.

const { sin, cos, abs, max, min, atan2, sqrt, cbrt, PI } = Math;
const hypot = (x, y, z=0) => sqrt(x * x + y * y + z * z);  // Math.hypot is very slow
const clamp = (v, a=0, b=1) => v < a ? a : v > b ? b : v;
const blend = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k / 4; };
const ball = (x, y, z, r) => hypot(x, y, z) - r;
const egg = (x, y, z, a, b, c) => {
    const k = hypot(x / a, y / b, z / c), g = hypot(x / (a * a), y / (b * b), z / (c * c));
    return g ? k * (k - 1) / g : -min(a, b, c);
};
const rod = (x, y, z, ax, ay, az, bx, by, bz, r0, r1) => {
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const t = clamp(((x - ax) * dx + (y - ay) * dy + (z - az) * dz) / (dx * dx + dy * dy + dz * dz));
    return hypot(x - ax - dx * t, y - ay - dy * t, z - az - dz * t) - (r0 + (r1 - r0) * t);
};

// Each: field(x, y, z) with y up and z toward the viewer, fitting in a unit
// ball. Optional tilt is a rotation [about x, about y, about z].
export const SUBJECTS = {
    knot: { name: 'Torus Knot', tilt: [0.25, 0.3, 0], field(x, y, z) {
        // A (2,3) knot: two strands winding around a ring.
        const a = atan2(y, x), r = hypot(x, y) - 0.62;
        let d = 9;
        for (let k = 0; k < 2; k++) {
            const t = 1.5 * a + PI * k;
            d = min(d, hypot(r - 0.23 * cos(t), z - 0.23 * sin(t)) - 0.13);
        }
        return d * 0.75;
    } },
    planet: { name: 'Ringed Planet', tilt: [0.42, 0, 0.38], field(x, y, z) {
        const r = hypot(x, z);
        const ring = max(abs(y) - 0.015, abs(r - 0.82) - 0.17, 0.02 - abs(r - 0.84));
        return min(ball(x, y, z, 0.5), ring) * 0.9;
    } },
    heart: { name: 'Heart', tilt: [0, 0.3, 0], field(x, y, z) {
        x *= 1.32; y = y * 1.32 + 0.1; z *= 1.9;
        return 0.4 * (sqrt(max(0, x * x + y * y + z * z - y * cbrt(x * x + 0.1 * z * z))) - 1);
    } },
    duck: { name: 'Rubber Duck', tilt: [0.12, -0.7, 0], field(x, y, z) {
        // Faces +z, turned to three-quarter view by the tilt.
        const ax = abs(x);
        let d = egg(x, y + 0.42, z + 0.08, 0.5, 0.4, 0.64);                  // body
        d = blend(d, rod(x, y, z, 0, -0.28, -0.55, 0, 0.02, -0.8, 0.2, 0.05), 0.2);   // tail
        d = blend(d, ball(x, y - 0.32, z - 0.26, 0.36), 0.1);                // head
        d = blend(d, egg(ax - 0.47, y + 0.32, z + 0.12, 0.1, 0.22, 0.36), 0.05);      // wings
        d = min(d, egg(x, y - 0.26, z - 0.68, 0.17, 0.055, 0.2));            // bill
        return min(d, ball(ax - 0.16, y - 0.43, z - 0.56, 0.055)) * 0.8;     // eyes
    } },
    gear: { name: 'Gears', tilt: [-0.45, 0.45, 0], field(x, y, z) {
        const gear = (x, y, z, radius, teeth, turn) => {
            const r = hypot(x, y), a = atan2(y, x) + turn;
            const edge = radius + 0.055 * clamp(cos(a * teeth) * 2.2, -1, 1);
            const spokes = max(abs(r - radius * 0.56) - radius * 0.2, 0.09 - abs(sin(a * 2.5)) * r);
            return max(r - edge, abs(z) - 0.11, 0.09 - r, -spokes);
        };
        return min(gear(x + 0.32, y + 0.2, z, 0.56, 16, 0), gear(x - 0.53, y - 0.42, z, 0.4, 12, 0.13)) * 0.7;
    } },
    tree: { name: 'Christmas Tree', tilt: [0.18, 0.3, 0], field(x, y, z) {
        const r = hypot(x, z), a = atan2(z, x);
        let d = max(r - 0.1, abs(y + 0.8) - 0.14);                           // trunk
        for (const [base, top, radius, balls] of [[-0.7, 0.02, 0.62, 9], [-0.3, 0.4, 0.48, 7], [0.1, 0.76, 0.34, 5]]) {
            const tall = top - base, slope = hypot(tall, radius);
            d = min(d, max(((y - top) * radius + r * tall) / slope, base - y) - 0.015);
            const part = PI * 2 / balls, turn = a - part * Math.round(a / part);
            d = min(d, hypot(r * cos(turn) - radius * 0.93, y - base - 0.03, r * sin(turn)) - 0.075);
        }
        const sy = y - 0.84, sr = hypot(x, sy);                              // star
        const point = abs(((atan2(x, sy) / (PI * 0.4) + 0.5) % 1 + 1) % 1 - 0.5) * PI * 0.4;
        const star = (sr * cos(point) * 0.42 + sr * sin(point) * 0.94 - 0.17 * 0.42) * 0.9;
        return min(d, max(star, abs(z) - 0.045)) * 0.75;
    } },
    snowman: { name: 'Snowman', tilt: [0.08, -0.45, 0], field(x, y, z) {
        const ax = abs(x);
        let d = blend(ball(x, y + 0.52, z, 0.42), ball(x, y - 0.02, z, 0.31), 0.06);
        d = blend(d, ball(x, y - 0.42, z, 0.23), 0.05);
        d = min(d, max(hypot(x, z) - 0.27, abs(y - 0.58) - 0.022));          // hat brim
        d = min(d, max(hypot(x, z) - 0.175, abs(y - 0.74) - 0.17));          // hat
        d = min(d, rod(x, y, z, 0, 0.42, 0.2, 0, 0.4, 0.47, 0.05, 0.008));   // carrot
        d = min(d, ball(ax - 0.085, y - 0.49, z - 0.205, 0.032));            // eyes
        for (const by of [0.13, 0, -0.13]) d = min(d, ball(x, y - by, z - 0.3, 0.036));  // buttons
        d = min(d, rod(ax, y, z, 0.26, 0.08, 0, 0.72, 0.34, 0.06, 0.036, 0.024));        // arms
        d = min(d, rod(ax, y, z, 0.58, 0.26, 0.04, 0.62, 0.42, 0.06, 0.024, 0.018));
        return d * 0.8;
    } },
    gyroid: { name: 'Coral Ball', tilt: [0.4, 0.5, 0], field(x, y, z) {
        const k = 6.2, g = sin(x * k) * cos(y * k) + sin(y * k) * cos(z * k) + sin(z * k) * cos(x * k);
        return max(ball(x, y, z, 0.94), (abs(g) - 0.55) / k * 0.6);
    } },
};

// Double a depth map's size. The engine re-sharpens the silhouettes.
function enlarge(src, w, h) {
    const out = new Float32Array(w * h * 4);
    for (let y = 0, p = 0; y < h * 2; y++) {
        const v = clamp(y / 2 - 0.25, 0, h - 1), y0 = min(h - 2, v | 0), fy = v - y0;
        for (let x = 0; x < w * 2; x++, p++) {
            const u = clamp(x / 2 - 0.25, 0, w - 1), x0 = min(w - 2, u | 0), fx = u - x0, i = y0 * w + x0;
            out[p] = (src[i] * (1 - fx) + src[i + 1] * fx) * (1 - fy) + (src[i + w] * (1 - fx) + src[i + w + 1] * fx) * fy;
        }
    }
    return out;
}

// March a subject to a depth map: 0 is the backdrop, objects span 0.25 to 1 so
// they float clear of it.
export function renderSubject(name, w, h) {
    if (w * h > 1.3e6) return enlarge(renderSubject(name, w >> 1, h >> 1), w >> 1, h >> 1);
    const { field, tilt } = SUBJECTS[name];
    const out = new Float32Array(w * h), size = min(w, h) * 0.46;
    const [sa, sb, sc] = tilt.map(sin), [ca, cb, cc] = tilt.map(cos);
    const view = (x, y, z) => {  // undo the tilt
        let t = x * cc + y * sc; y = y * cc - x * sc; x = t;
        t = y * ca + z * sa; z = z * ca - y * sa; y = t;
        t = x * cb - z * sb; z = z * cb + x * sb;
        return field(t, y, z);
    };
    // Step from z toward the back until within `near` of the surface.
    const march = (x, y, z, near) => {
        const reach = 1.1 - x * x - y * y, far = reach > 0 ? -sqrt(reach) : z;
        for (let n = 0; n < 90 && z > far; n++) {
            const d = view(x, y, z);
            if (d < near) return z;
            z -= max(d - near * 0.5, 0.002);
        }
        return -9;
    };
    // One thick ray per block finds empty space and a head start for the rest.
    const BLOCK = 8, thick = BLOCK * 0.75 / size;
    let lo = 1, hi = -1;
    out.fill(-9);
    for (let by = 0; by < h; by += BLOCK)
        for (let bx = 0; bx < w; bx += BLOCK) {
            const cx = (bx + BLOCK / 2 - w / 2) / size, cy = (h / 2 - by - BLOCK / 2) / size;
            if (cx * cx + cy * cy > 1.2) continue;
            const start = march(cx, cy, 1.05, thick);
            if (start < -8) continue;
            for (let py = by; py < min(h, by + BLOCK); py++)
                for (let px = bx; px < min(w, bx + BLOCK); px++) {
                    const z = march((px + 0.5 - w / 2) / size, (h / 2 - py - 0.5) / size, start + thick, 0.0015);
                    if (z < -8) continue;
                    out[py * w + px] = z;
                    if (z < lo) lo = z;
                    if (z > hi) hi = z;
                }
        }
    for (let p = 0; p < out.length; p++)
        out[p] = out[p] < -8 ? 0 : 0.25 + 0.75 * (out[p] - lo) / (hi - lo || 1);
    return out;
}
