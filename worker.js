'use strict';

// Renders off the main thread so the page stays responsive. The depth map is
// kept between jobs, since most changes only touch the pattern.

import { blur, recommendDepth, renderStereogram } from './engine.js';
import { renderGlasses } from './glasses.js';
import { renderModel } from './model.js';
import { addBackdrop, renderSubject } from './subjects.js';

let model = null, depth = null, mask = null, width = 0, height = 0, patternImage = null, patternVersion = 0, cache = {};

// Round flat lettering into a pillow, so it has shape as well as height.
function puff(mask) {
    const soft = blur(mask, width, height, height * 0.018);
    return mask.map((m, i) => m * (0.72 + 0.28 * Math.min(1, Math.max(0, soft[i] * 2 - 1))));
}

const handlers = {
    depth(job) {
        ({ width, height } = job);
        depth = job.subject ? renderSubject(job.subject, width, height, job.place)
            : job.model ? renderModel(model, job.place, width, height)
            : job.puff ? puff(job.depth) : job.depth;
        cache = {};
        mask = depth.map(d => d > 0.02 ? 1 : 0);
        depth = addBackdrop(depth, job.backdrop, width, height);
        postMessage({ type: 'depth', depth, width, height });
    },
    model(job) { model = job.triangles; },
    patternImage(job) { patternImage = job.image; patternVersion++; },
    auto({ params }) {
        postMessage({ type: 'auto', value: recommendDepth(depth, width, height, params) });
    },
    render({ params }) {
        const render = params.pattern === 'glasses' ? renderGlasses : renderStereogram;
        const result = render({ depth, mask, width, height, params, patternImage, patternVersion, cache },
            (value) => postMessage({ type: 'progress', value }));
        postMessage({ type: 'done', ...result }, [result.pixels.buffer]);
    },
};

onmessage = ({ data }) => {
    try {
        handlers[data.type](data);
    } catch (error) {
        postMessage({ type: 'error', job: data.type, message: String(error) });
    }
};
