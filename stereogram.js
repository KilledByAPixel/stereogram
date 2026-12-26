'use strict';

///////////////////////////////////////////////////////////////////////////////
// Page: controls, depth sources and display. The rendering itself lives in
// engine.js and runs in worker.js.

import { CAMERA, START, isModel, parseModel, renderModel } from './model.js';
import { PALETTES } from './patterns.js';
import { BACKDROPS, SUBJECTS, renderSubject } from './subjects.js';

const PI = Math.PI;
const byId = (id) => document.getElementById(id);
const randomSeed = () => Math.random() * 1e6 | 0;

const mainCanvas  = byId('mainCanvas');
const depthCanvas = byId('depthCanvas');
const mainCtx     = mainCanvas.getContext('2d');
const depthCtx    = depthCanvas.getContext('2d');
const canvasArea  = byId('canvasArea');
const dropOverlay = byId('dropOverlay');

// Offscreen canvas for image processing
const offCanvas = document.createElement('canvas');
const offCtx    = offCanvas.getContext('2d', { willReadFrequently: true });

///////////////////////////////////////////////////////////////////////////////
// STATE

let uploadedDepth = null;     // image element, when the depth map is an upload
let uploadedModel = null;     // triangles, when a 3D model is
let place = { ...START };     // how the object is turned, zoomed and moved, see model.js
let hasPatternImage = false;
let lastResult = null;        // { image, repeat } of the finished render

///////////////////////////////////////////////////////////////////////////////
// WORKER

const worker = new Worker('worker.js', { type: 'module' });
let busy = false, renderPending = false;

worker.onerror = (e) => showStatus('Could not start the renderer: ' + (e.message || 'module workers are not supported'));
worker.onmessage = ({ data }) => {
    switch (data.type) {
        case 'depth': showDepth(data); break;
        case 'progress': setProgress(data.value); break;
        case 'auto':
            depthSlider.value = data.value.toFixed(2);
            depthSlider.dispatchEvent(new Event('input'));
            break;
        case 'done':
            lastResult = { image: new ImageData(data.pixels, data.width, data.height), repeat: data.repeat };
            present();
            finishRender();
            break;
        case 'error':
            console.error(data.job, data.message);
            showStatus('Something went wrong: ' + data.message);
            if (data.job === 'render') finishRender();
            break;
    }
};

// Only one render runs at a time. Changes made meanwhile collapse into a single
// follow-up, so dragging a slider never builds up a queue.
function startRender() {
    clearTimeout(debounceTimer);
    if (busy) { renderPending = true; return; }
    const params = getParams();
    if (params.pattern === 'custom' && !hasPatternImage) {
        showStatus('Upload a pattern image to use this style');
        canvasWrapper.classList.remove('turning');
        return;
    }
    showStatus('');
    busy = true;
    setProgress(0);
    worker.postMessage({ type: 'render', params });
}
function finishRender() {
    busy = false;
    setProgress(1);
    if (!renderPending && !drag && !wheelTimer) canvasWrapper.classList.remove('turning');
    if (renderPending) { renderPending = false; startRender(); }
}

let debounceTimer = null;
function debouncedRender() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(startRender, 60);
}

///////////////////////////////////////////////////////////////////////////////
// PARAMS

const getResolution = () => resolutionSelect.value.split('x').map(Number);

function getParams() {
    return {
        depthScale:   parseFloat(depthSlider.value),
        repeatCount:  parseInt(repeatSlider.value),
        invert:       invertCheck.checked,
        glow:         parseFloat(glowSlider.value),
        depthColor:   parseFloat(depthColorSlider.value),
        relief:       parseFloat(reliefSlider.value),
        outline:      parseFloat(outlineSlider.value),
        outlineColor: outlineColor.value,
        pattern:      patternSelect.value,
        palette:      paletteSelect.value,
        textureScale: parseFloat(scaleSlider.value),
        grain:        parseFloat(grainSlider.value),
        hueVariance:  parseFloat(hueVarSlider.value),
        saturation:   parseFloat(satSlider.value),
        contrast:     parseFloat(contrastSlider.value),
        seed:         parseInt(seedInput.value) || 0,
    };
}

///////////////////////////////////////////////////////////////////////////////
// DISPLAY

function present() {
    if (!lastResult) return;
    const { image, repeat } = lastResult;
    mainCanvas.width = image.width;
    mainCanvas.height = image.height;
    mainCtx.putImageData(image, 0, 0);
    if (dotsCheck.checked && repeat) drawConvergenceDots(repeat);
}

function drawConvergenceDots(repeat) {
    const r = Math.max(6, Math.round(repeat * 0.045));
    mainCtx.fillStyle = '#fff';
    mainCtx.strokeStyle = '#000';
    mainCtx.lineWidth = Math.max(2, r / 4);
    for (const side of [-1, 1]) {
        mainCtx.beginPath();
        mainCtx.arc(mainCanvas.width / 2 + side * repeat / 2, r * 2.5, r, 0, PI * 2);
        mainCtx.fill();
        mainCtx.stroke();
    }
}

function showDepth({ depth, width, height }) {
    depthCanvas.width = width;
    depthCanvas.height = height;
    const image = depthCtx.createImageData(width, height);
    for (let i = 0; i < depth.length; i++) {
        image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = depth[i] * 255;
        image.data[i * 4 + 3] = 255;
    }
    depthCtx.putImageData(image, 0, 0);
}

function setProgress(value) {
    progressFill.style.width = value * 100 + '%';
    progressBar.classList.toggle('active', value < 1);
}
function showStatus(text) { statusText.textContent = text; }

///////////////////////////////////////////////////////////////////////////////
// DEPTH SOURCES

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Failed to load: ' + src));
        img.src = src;
    });
}
async function loadFile(file) {
    const url = URL.createObjectURL(file);
    try { return await loadImage(url); }
    finally { URL.revokeObjectURL(url); }
}

function clearOffscreen() {
    const [w, h] = getResolution();
    offCanvas.width = w;
    offCanvas.height = h;
    offCtx.fillStyle = '#000';
    offCtx.fillRect(0, 0, w, h);
    return [w, h];
}

function sendOffscreenDepth(puff = false) {
    const { width, height } = offCanvas;
    const { data } = offCtx.getImageData(0, 0, width, height);
    const depth = new Float32Array(width * height);
    for (let i = 0; i < depth.length; i++) depth[i] = data[i * 4] / 255;
    worker.postMessage({ type: 'depth', depth, width, height, puff, backdrop: backdropSelect.value }, [depth.buffer]);
}

function sendImageDepth(image) {
    const [w, h] = clearOffscreen();
    // Fit (contain) image into canvas without stretching.
    const scale = Math.min(w / image.width, h / image.height);
    const dw = image.width * scale, dh = image.height * scale;
    offCtx.imageSmoothingQuality = 'high';
    offCtx.drawImage(image, (w - dw) / 2, (h - dh) / 2, dw, dh);
    sendOffscreenDepth();
}

function sendTextDepth() {
    const [w, h] = clearOffscreen();
    // Measure at a known size, then break the text wherever lets it be biggest.
    const font = (size) => offCtx.font = `${size}px ${fontSelect.value}`;
    font(100);
    const text = textInput.value.trim() || ' ';
    const words = text.split(/\s+/), measure = (t) => offCtx.measureText(t).width;
    const m = offCtx.measureText(text);
    const up = m.actualBoundingBoxAscent || 80, down = m.actualBoundingBoxDescent || 0;
    const spacing = (up + down) * 1.15;

    const widths = new Set();
    for (let i = 0; i < words.length; i++)
        for (let j = i; j < words.length; j++) widths.add(measure(words.slice(i, j + 1).join(' ')));
    let lines = [text], size = 0;
    for (const limit of widths) {
        const wrapped = [];
        for (const word of words) {
            const longer = wrapped.length ? wrapped.at(-1) + ' ' + word : word;
            if (wrapped.length && measure(longer) <= limit) wrapped[wrapped.length - 1] = longer;
            else wrapped.push(word);
        }
        const wide = Math.max(1, ...wrapped.map(measure));
        const tall = spacing * (wrapped.length - 1) + up + down;
        const fit = 100 * Math.min(w * 0.9 / wide, h * 0.88 / tall);
        if (fit > size) { size = fit; lines = wrapped; }
    }

    font(size);
    offCtx.fillStyle = '#fff';
    offCtx.textAlign = 'center';
    const scale = size / 100, tall = spacing * (lines.length - 1) + up + down;
    lines.forEach((line, i) =>
        offCtx.fillText(line, w / 2, h / 2 + (up + spacing * i - tall / 2) * scale));
    sendOffscreenDepth(true);
}

// Send the selected depth source to the worker at the current resolution.
let sourceRequest = 0;
async function updateDepth() {
    const request = ++sourceRequest, source = presetSelect.value;
    if (source === 'text') sendTextDepth();
    else if (canTurn()) {
        const [width, height] = getResolution();
        worker.postMessage({ type: 'depth', subject: source, model: !source, place, width, height, backdrop: backdropSelect.value });
    } else {
        try {
            const image = source ? await loadImage(source) : uploadedDepth;
            if (request !== sourceRequest) return;  // a newer choice won
            sendImageDepth(image);
        } catch (e) {
            console.error(e);
            showStatus('Could not load that depth map');
            return;
        }
    }
    startRender();
}

async function loadFileAsDepth(file) {
    if (isModel(file.name)) {
        try { uploadedModel = parseModel(await file.arrayBuffer(), file.name); }
        catch (e) { showStatus('Could not read that model: ' + e.message); return; }
        worker.postMessage({ type: 'model', triangles: uploadedModel });
        uploadedDepth = null;
    } else {
        try { uploadedDepth = await loadFile(file); }
        catch { showStatus('Could not read that image'); return; }
        uploadedModel = null;
    }
    presetSelect.value = '';
    resetPlace();
    syncVisibility();
    canvasWrapper.classList.toggle('fresh', canTurn());
    updateDepth();
}

async function loadFileAsPattern(file) {
    let image;
    try { image = await loadFile(file); }
    catch { showStatus('Could not read that image'); return; }
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, image.width, image.height);
    worker.postMessage({ type: 'patternImage', image: { data, width, height } });
    hasPatternImage = true;
    patternSelect.value = 'custom';
    syncVisibility();
    startRender();
}

///////////////////////////////////////////////////////////////////////////////
// PLACING THE OBJECT
//
// Drag to spin and tilt it, use the wheel to zoom, and hold the wheel to pan. Meanwhile this shows
// a small shaded view of the object, drawn right here so that it keeps up. The picture
// itself is made again on letting go.

const canvasWrapper = byId('canvasWrapper'), turnCanvas = byId('turnCanvas');
let drag = null, wheelTimer = 0, previewFrame = 0, previewSize = 240;

function canTurn() { return !!SUBJECTS[presetSelect.value] || !presetSelect.value && !!uploadedModel; }

// Models start at an angle, since many are plain from the front.
function resetPlace() { place = { ...START, yaw: presetSelect.value ? 0 : -0.5 }; }

function drawPreview() {
    const started = performance.now(), [fullW, fullH] = getResolution();
    const w = previewSize, h = Math.round(w * fullH / fullW), subject = presetSelect.value;
    const depth = subject ? renderSubject(subject, w, h, place) : renderModel(uploadedModel, place, w, h);
    const image = new ImageData(w, h), steep = w * 0.25;
    for (let y = 0, p = 0; y < h; y++)
        for (let x = 0; x < w; x++, p++) {
            const d = depth[p], a = depth[p - 1] ?? d, b = depth[p - w] ?? d;
            // Light it from the slope, except across an edge.
            const dx = a && Math.abs(d - a) < 0.15 ? (d - a) * steep : 0, dy = b && Math.abs(d - b) < 0.15 ? (d - b) * steep : 0;
            const lit = d ? (0.45 + 0.35 * d) * Math.max(0.15, (0.5 * dx + 0.6 * dy + 0.8) / Math.hypot(1, dx, dy)) * 1.5 : 0.09;
            image.data.set([lit * 215, lit * 230, lit * 255, 255], p * 4);
        }
    turnCanvas.width = w;
    turnCanvas.height = h;
    turnCanvas.style.width = mainCanvas.clientWidth + 'px';
    turnCanvas.style.height = mainCanvas.clientHeight + 'px';
    turnCanvas.getContext('2d').putImageData(image, 0, 0);
    // Settle on a size that keeps up with the mouse.
    const time = performance.now() - started;
    if (time > 40) previewSize = Math.max(120, Math.round(w * 0.75));
    else if (time < 12) previewSize = Math.min(640, Math.round(w * 1.2));
}

function showPreview() {
    canvasWrapper.classList.remove('fresh');
    previewFrame ||= requestAnimationFrame(() => {
        previewFrame = 0;
        if (!drag && !wheelTimer) return;
        drawPreview();
        canvasWrapper.classList.add('turning');
    });
}

const canPlace = () => canTurn() && !document.fullscreenElement;
canvasWrapper.addEventListener('pointerdown', (e) => {
    if (drag || e.button > 1 || !canPlace()) return;
    e.preventDefault();
    canvasWrapper.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, pan: e.button === 1, x: e.clientX, y: e.clientY, moved: false };
});
canvasWrapper.addEventListener('mousedown', (e) => { if (e.button === 1 && canPlace()) e.preventDefault(); });  // no autoscroll
canvasWrapper.addEventListener('pointermove', (e) => {
    if (e.pointerId !== drag?.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, wide = mainCanvas.clientWidth, tall = mainCanvas.clientHeight;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    drag.x = e.clientX;
    drag.y = e.clientY;
    const limit = (v, most) => Math.max(-most, Math.min(most, v));
    if (drag.pan) {  // its middle always stays in the picture
        place.x = limit(place.x + dx / tall, wide / tall / 2);
        place.y = limit(place.y + dy / tall, 0.5);
    } else {  // tilt no further than straight above or below, so it can't flip over
        const speed = 4 / Math.min(wide, tall), level = SUBJECTS[presetSelect.value]?.tilt[0] ?? CAMERA;
        place.yaw += dx * speed;
        place.pitch = limit(level + place.pitch + dy * speed, PI / 2) - level;
    }
    showPreview();
});
for (const type of ['pointerup', 'pointercancel'])
    canvasWrapper.addEventListener(type, (e) => {
        if (e.pointerId !== drag?.id) return;
        const { moved } = drag;
        drag = null;
        if (moved) updateDepth();
    });
canvasWrapper.addEventListener('wheel', (e) => {
    if (!canPlace()) return;
    e.preventDefault();
    const amount = e.deltaY * (e.deltaMode ? 33 : 1);  // some browsers count lines
    place.zoom = Math.max(0.3, Math.min(6, place.zoom * Math.exp(-amount * 0.0012)));
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => { wheelTimer = 0; if (!drag) updateDepth(); }, 300);
    showPreview();
}, { passive: false });
turnResetBtn.addEventListener('click', () => { resetPlace(); updateDepth(); });
tipBtn.addEventListener('click', () => { place.tip = (place.tip + 1) % 4; updateDepth(); });

///////////////////////////////////////////////////////////////////////////////
// CONTROLS

function syncVisibility() {
    const isText = presetSelect.value === 'text';
    textGroup.hidden = fontGroup.hidden = !isText;
    turnGroup.hidden = !canTurn();
    tipBtn.hidden = !!presetSelect.value;
    canvasWrapper.classList.toggle('turnable', canTurn());
    depthCanvas.style.display = showHeightCheck.checked ? 'block' : 'none';

    const pattern = patternSelect.value;
    const glasses = pattern === 'glasses', plain = ['dots', 'checkerboard', 'custom', 'glasses'].includes(pattern);
    const disable = (group, off) => group.classList.toggle('disabled', off);
    for (const group of [paletteGroup, satGroup, contrastGroup]) disable(group, plain);
    for (const group of [repeatGroup, depthColorGroup, reliefGroup, dotsGroup]) disable(group, glasses);
    disable(hueVarGroup, plain || paletteSelect.value !== 'random');
    disable(scaleGroup, glasses || pattern === 'custom');
    disable(grainGroup, glasses || ['dots', 'checkerboard'].includes(pattern));
    disable(seedGroup, glasses || ['checkerboard', 'custom'].includes(pattern));
}

for (const [parent, list] of [[subjectOptions, SUBJECTS], [paletteSelect, PALETTES], [backdropSelect, BACKDROPS]])
    for (const [value, { name }] of Object.entries(list)) parent.append(new Option(name, value, value === 'duck' || value === 'candy'));
presetSelect.value = 'duck';
paletteSelect.value = 'candy';

const showValue = (slider) => {
    const decimals = (slider.step.split('.')[1] || '').length;
    byId(slider.id.replace('Slider', 'Val')).textContent = parseFloat(slider.value).toFixed(decimals);
};
const sliders = document.querySelectorAll('.sidebar input[type="range"]');
for (const slider of sliders) {
    showValue(slider);
    slider.addEventListener('input', () => { showValue(slider); debouncedRender(); });
}

const newSeed = () => { if (!seedLockCheck.checked) seedInput.value = randomSeed(); };
for (const el of [seedInput, outlineColor]) el.addEventListener('input', debouncedRender);
seedRandomBtn.addEventListener('click', () => { seedInput.value = randomSeed(); startRender(); });
regenerateBtn.addEventListener('click', () => { newSeed(); startRender(); });

for (const el of [patternSelect, paletteSelect, invertCheck])
    el.addEventListener('change', () => { syncVisibility(); startRender(); });
showHeightCheck.addEventListener('change', syncVisibility);
dotsCheck.addEventListener('change', present);

for (const el of [resolutionSelect, backdropSelect]) el.addEventListener('change', updateDepth);
presetSelect.addEventListener('change', () => { canvasWrapper.classList.remove('fresh'); resetPlace(); syncVisibility(); updateDepth(); });
textInput.addEventListener('input', updateDepth);
fontSelect.addEventListener('change', updateDepth);

autoDepthBtn.addEventListener('click', () => worker.postMessage({ type: 'auto', params: getParams() }));

surpriseBtn.addEventListener('click', () => {
    const pick = (list) => list[Math.random() * list.length | 0];
    const artistic = ['silk', 'leaves', 'blossoms', 'gems', 'fish', 'stars', 'hearts', 'snowflakes', 'mosaic', 'subject'];
    patternSelect.value = pick(artistic.filter(p => p !== patternSelect.value));
    paletteSelect.value = pick([...paletteSelect.options].map(o => o.value).filter(p => p !== paletteSelect.value));
    newSeed();
    syncVisibility();
    startRender();
});

fullscreenBtn.hidden = !document.fullscreenEnabled;  // iPhones can't
fullscreenBtn.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else mainCanvas.requestFullscreen();
});

saveBtn.addEventListener('click', () => mainCanvas.toBlob((blob) => {
    const a = document.createElement('a');
    a.download = 'stereogram.png';
    a.href = URL.createObjectURL(blob);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1e4);
}));

resetBtn.addEventListener('click', () => {
    for (const slider of sliders) { slider.value = slider.defaultValue; showValue(slider); }
    for (const el of document.querySelectorAll('.sidebar input[type="checkbox"]')) el.checked = el.defaultChecked;
    outlineColor.value = outlineColor.defaultValue;
    const source = () => resolutionSelect.value + backdropSelect.value + JSON.stringify(place), oldSource = source();
    resetPlace();
    for (const select of [patternSelect, paletteSelect, resolutionSelect, backdropSelect])
        select.value = [...select.options].find(o => o.defaultSelected)?.value ?? select.options[0].value;
    syncVisibility();
    if (source() !== oldSource) updateDepth();
    else startRender();
});

///////////////////////////////////////////////////////////////////////////////
// FILES

for (const [input, load] of [[fileInput, loadFileAsDepth], [patternInput, loadFileAsPattern]])
    input.addEventListener('change', () => {
        if (input.files[0]) load(input.files[0]);
        input.value = '';  // so picking the same file again still counts
    });

let dragCounter = 0;
canvasArea.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragCounter++;
    dropOverlay.classList.add('active');
});
canvasArea.addEventListener('dragover', (e) => e.preventDefault());
canvasArea.addEventListener('dragleave', (e) => {
    e.preventDefault();
    if (--dragCounter <= 0) { dragCounter = 0; dropOverlay.classList.remove('active'); }
});
canvasArea.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    dropOverlay.classList.remove('active');
    const file = e.dataTransfer.files[0];
    if (!file) return;
    if (file.type.startsWith('image/') || isModel(file.name)) loadFileAsDepth(file);
    else showStatus('Drop an image, or a 3D model saved as OBJ or STL');
});

///////////////////////////////////////////////////////////////////////////////
// STARTUP

seedInput.value = randomSeed();
syncVisibility();
updateDepth();
