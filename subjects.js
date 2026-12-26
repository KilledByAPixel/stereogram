'use strict';

///////////////////////////////////////////////////////////////////////////////
// SUBJECTS
//
// Built-in objects, modeled as distance fields and ray marched straight to a
// depth map at whatever size is needed, so silhouettes are always sharp.

import { START } from './model.js';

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

// A swept fin: a flat triangle from the root edge a-b to the tip c, in the plane
// (u, v), `off` away from it, thinner toward the tip.
const makeFin = ([au, av], [bu, bv], [cu, cv], thick) => {
    const turn = (bu - au) * (cv - av) - (bv - av) * (cu - au) > 0 ? 1 : -1;
    const edge = (pu, pv, qu, qv) => {
        const k = turn / hypot(qu - pu, qv - pv), nu = (qv - pv) * k, nv = (pu - qu) * k;
        return [nu, nv, -(pu * nu + pv * nv)];
    };
    const [a0, a1, a2] = edge(au, av, bu, bv), [b0, b1, b2] = edge(bu, bv, cu, cv), [c0, c1, c2] = edge(cu, cv, au, av);
    const long = 1 / hypot((au + bu) / 2 - cu, (av + bv) / 2 - cv);
    return (u, v, off) => {
        const flat = max(a0 * u + a1 * v + a2, b0 * u + b1 * v + b2, c0 * u + c1 * v + c2);
        const near = max(flat, abs(off) - thick);
        if (near > 0.12) return near - 0.008;
        return max(flat, abs(off) - thick * (1 - 0.7 * clamp(1 - hypot(u - cu, v - cv) * long))) - 0.008;
    };
};

// Shark body: [position along it, radius, slope], tail to nose.
const GIRTH = [[-0.95, 0.035, 0], [-0.7, 0.055, 0.2], [-0.3, 0.19, 0.3], [0.12, 0.26, 0], [0.6, 0.185, -0.3], [0.88, 0.085, -0.45], [0.97, 0.02, -1.2]];

const SHARK_FINS = {
    back:   makeFin([0.24, 0.17], [-0.12, 0.17], [-0.17, 0.52], 0.035),
    side:   makeFin([0.34, 0.12], [0.04, 0.12], [-0.14, 0.62], 0.03),
    upper:  makeFin([-0.72, 0], [-0.93, 0], [-1.02, 0.46], 0.03),
    lower:  makeFin([-0.72, 0.02], [-0.93, 0.02], [-1, -0.3], 0.028),
    second: makeFin([-0.48, 0.07], [-0.6, 0.07], [-0.65, 0.19], 0.018),
};

// Each: field(x, y, z) with y up and z toward the viewer, fitting in a unit
// ball. Optional tilt is a rotation [about x, about y, about z], and zoom enlarges
// it when the picture is wide enough.
export const SUBJECTS = {
    knot: { name: 'Torus Knot', tilt: [0.25, 0.3, 0], field(x, y, z) {
        // A (2,3) knot: two strands winding around a ring. For each, start at the
        // point level with us and slide along the strand to the closest one.
        let best = 9;
        for (let k = 0; k < 2; k++) {
            let a = atan2(y, x) + PI * 2 * k, d = 0;
            for (let n = 0; n < 4; n++) {
                const ca = cos(a), sa = sin(a), r = 0.62 + 0.23 * cos(1.5 * a), turn = -0.345 * sin(1.5 * a);
                const dx = x - r * ca, dy = y - r * sa, dz = z - 0.23 * sin(1.5 * a), rise = 0.345 * cos(1.5 * a);
                d = hypot(dx, dy, dz);
                a += clamp((dx * (turn * ca - r * sa) + dy * (turn * sa + r * ca) + dz * rise) /
                    (turn * turn + r * r + rise * rise), -0.3, 0.3);
            }
            best = min(best, d);
        }
        return (best - 0.13) * 0.8;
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
    shark: { name: 'Shark', tilt: [0.12, -0.92, 0.1], zoom: 1.5, field(x, y, z) {
        // Faces +z.
        x -= 0.09 * sin(z * 2.6 + 0.4) * clamp(0.7 - z);                     // body curves as it swims
        const ax = abs(x);
        let k = 1;
        while (k < GIRTH.length - 1 && z > GIRTH[k][0]) k++;
        const [z0, r0, s0] = GIRTH[k - 1], [z1, r1, s1] = GIRTH[k], step = z1 - z0, t = clamp((z - z0) / step);
        const girth = r0 + (r1 - r0) * t * t * (3 - 2 * t) + step * t * (1 - t) * (s0 * (1 - t) - s1 * t);
        let d = (hypot(x / 0.86, y, max(0, abs(z) - 0.95)) - girth) * 0.7;
        const { back, side, upper, lower, second } = SHARK_FINS;
        d = blend(d, back(z, y, x), 0.05);
        d = blend(d, side(z, ax, y + 0.12 + (ax - 0.15) * 0.55), 0.05);
        if (z < -0.3) d = blend(blend(blend(d, upper(z, y, x), 0.04), lower(z, y, x), 0.04), second(z, y, x), 0.03);
        if (z < 0.1) return d * 0.8;
        // Open mouth: cut a wedge under the snout, then add the jaw and teeth.
        const hinge = z - 0.42, roof = y + 0.075 + 0.06 * hinge;
        d = max(d, -max(roof, -(y + 0.075 + 0.95 * hinge), -hinge) * 0.8);
        d = blend(d, rod(x * 0.62, y, z, 0, -0.17, 0.36, 0, -0.27, 0.66, 0.085, 0.035), 0.04);
        const a = atan2(x, z - 0.63), part = 0.27, turn = a - part * Math.round(a / part), r = hypot(x, z - 0.63);
        if (abs(a) < 1.7)
            d = min(d, max(hypot(r * cos(turn) - 0.112, r * sin(turn)) - 0.024 * clamp((roof + 0.07) / 0.07), abs(roof + 0.025) - 0.045) * 0.7);
        d = min(d, ball(ax - 0.128, y - 0.045, z - 0.62, 0.03));             // eyes
        for (const gz of [0.22, 0.28, 0.34])                                 // gills
            d = max(d, -egg(ax - 0.23, y + 0.02, z - gz, 0.05, 0.1, 0.014));
        return d * 0.75;
    } },
    gyroid: { name: 'Coral Ball', tilt: [0.4, 0.5, 0], field(x, y, z) {
        const k = 6.2, g = sin(x * k) * cos(y * k) + sin(y * k) * cos(z * k) + sin(z * k) * cos(x * k);
        return max(ball(x, y, z, 0.94), (abs(g) - 0.55) / k * 0.6);
    } },
};

// Find how near the surface is at every pixel, or -9 where there is none. Big sizes
// start from a half size version and only march again where it has an edge.
function marchSubject(subject, place, w, h) {
    const { field, tilt, zoom = 1 } = subject;
    const out = new Float32Array(w * h), size = min(w, h * zoom) * 0.46 * place.zoom;
    const midX = w / 2 + place.x * h, midY = h / 2 + place.y * h, sy = sin(place.yaw), cy = cos(place.yaw);
    const turned = place.yaw || place.pitch, sp = sin(tilt[0] + place.pitch), cp = cos(tilt[0] + place.pitch);
    const [sa, sb, sc] = tilt.map(sin), [ca, cb, cc] = tilt.map(cos);
    const view = (x, y, z) => {  // undo the turning and the tilt
        if (turned) {
            const up = y * cp + z * sp, back = z * cp - y * sp, front = back * cy + x * sy;
            x = x * cy - back * sy; y = up * ca - front * sa; z = up * sa + front * ca;
        }
        let t = x * cc + y * sc; y = y * cc - x * sc; x = t;
        t = y * ca + z * sa; z = z * ca - y * sa; y = t;
        t = x * cb - z * sb; z = z * cb + x * sb;
        return field(t, y, z);
    };
    // Step from z toward the back until within `near` of the surface.
    const march = (x, y, z, near) => {
        const reach = 1.1 - x * x - y * y, far = reach > 0 ? -sqrt(reach) : z;
        for (let n = 0; n < 600 && z > far; n++) {  // grazing rays need many
            const d = view(x, y, z);
            if (d < near) {
                for (let k = 0; k < 4 && near < 0.01; k++) z -= view(x, y, z);  // settle onto it
                return z;
            }
            z -= max(d - near * 0.5, 0.002);
        }
        return -9;
    };
    const marchPixel = (px, py, z) => march((px + 0.5 - midX) / size, (midY - py - 0.5) / size, z, 0.0015);

    if (w * h > 1.3e6) {
        const hw = w >> 1, hh = h >> 1, half = marchSubject(subject, place, hw, hh);
        for (let y = 0, p = 0; y < h; y++) {
            const v = clamp(y / 2 - 0.25, 0, hh - 1), y0 = min(hh - 2, v | 0), fy = v - y0;
            for (let x = 0; x < w; x++, p++) {
                const u = clamp(x / 2 - 0.25, 0, hw - 1), x0 = min(hw - 2, u | 0), fx = u - x0, i = y0 * hw + x0;
                const a = half[i], b = half[i + 1], c = half[i + hw], d = half[i + hw + 1];
                const hi = max(a, b, c, d);
                out[p] = hi < -8 ? -9 : hi - min(a, b, c, d) > 0.02 ? marchPixel(x, y, hi + 0.04)
                    : (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
            }
        }
        return out;
    }
    // One thick ray per block finds empty space and a head start for the rest.
    const BLOCK = 8, thick = BLOCK * 0.75 / size;
    out.fill(-9);
    for (let by = 0; by < h; by += BLOCK)
        for (let bx = 0; bx < w; bx += BLOCK) {
            const x = (bx + BLOCK / 2 - midX) / size, y = (midY - by - BLOCK / 2) / size;
            if (x * x + y * y > 1.2) continue;
            const start = march(x, y, 1.05, thick);
            if (start < -8) continue;
            for (let py = by; py < min(h, by + BLOCK); py++)
                for (let px = bx; px < min(w, bx + BLOCK); px++)
                    out[py * w + px] = marchPixel(px, py, start + thick);
        }
    return out;
}

// Render a subject to a depth map: 0 is the backdrop, objects span 0.25 to 1 so
// they float clear of it.
export function renderSubject(name, w, h, place = START) {
    const out = marchSubject(SUBJECTS[name], place, w, h);
    let lo = 1, hi = -1;
    for (const z of out) if (z > -8) { if (z < lo) lo = z; if (z > hi) hi = z; }
    for (let p = 0; p < out.length; p++)
        out[p] = out[p] < -8 ? 0 : 0.25 + 0.75 * (out[p] - lo) / (hi - lo || 1);
    return out;
}

///////////////////////////////////////////////////////////////////////////////
// BACKDROPS

// What is behind the object, 0 far to 1 near, for x and y from -1 to 1 across the
// shorter side of the picture.
export const BACKDROPS = {
    flat: { name: 'Flat' },
    bowl: { name: 'Bowl', shape: (x, y) => 1 - Math.exp(-0.55 * (x * x + y * y)) },
    ripples: { name: 'Ripples', shape: (x, y) => { const r = hypot(x, y); return 0.5 + 0.5 * cos(r * 9) / (1 + 0.35 * r); } },
    waves: { name: 'Waves', shape: (x, y) => 0.5 + 0.3 * sin(y * 5 + 1.2 * sin(x * 1.7)) + 0.2 * sin(x * 3.1 + y * 1.5 + 1) },
    dunes: { name: 'Sea Floor', shape: (x, y) => {
        const floor = clamp((y + 0.1) / 1.1), rise = floor * floor * (3 - 2 * floor);
        return rise * (0.84 + 0.1 * sin(x * 4 + 2 * sin(y * 3)) + 0.06 * sin(y * 15 + 2 * sin(x * 2.3)));
    } },
};

// Stand a depth map in front of a backdrop. Whatever is black in it is empty.
export function addBackdrop(depth, name, w, h) {
    const { shape } = BACKDROPS[name] || {}, unit = 2 / min(w, h), DEEP = 0.3;
    if (!shape) return depth;
    const out = new Float32Array(depth.length);
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const back = DEEP * shape((x - w / 2) * unit, (y - h / 2) * unit), d = depth[p];
            out[p] = d > 0.02 ? max(back, 0.12 + 0.88 * d) : back;
        }
    return out;
}
