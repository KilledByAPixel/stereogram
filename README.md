# Stereogram Generator

A browser-based tool for generating 3D autostereograms (Magic Eye style images) from 3D models, text and depth maps. Pure HTML/JS, no build step, no dependencies.

![A rubber duck hidden in a pattern of tiny rubber ducks](images/duck.jpg)

## [▶ Try the Live Demo](https://killedbyapixel.github.io/stereogram/)

## Features

### Depth sources
- Built-in objects: rubber duck, shark, torus knot, ringed planet, heart, gears, coral ball, Christmas tree, snowman
- **Your own 3D models**: drop in an OBJ or STL file
- Drag the picture to spin and tilt a model or built-in object, use the wheel to zoom, and hold the wheel to pan. **Tip** stands up a model that loaded lying down
- Built-in depth maps: box frame, sphere, ring, pyramid, waves
- 3D text with selectable font, wrapped to fill the picture
- **Backdrops** put a bowl, ripples, waves or a sea floor behind the object instead of a flat wall
- Upload your own grayscale depth map (drag-and-drop onto the canvas); dithering, compression noise and banding are cleaned up automatically

### Pattern styles
- **Mini Objects** builds the pattern out of tiny copies of whatever is hidden in it, including your own depth maps and text
- Liquid silk, leaves, blossoms, gems, fish, stars, hearts, snowflakes and mosaic
- Gradient, warped and pixelated noise, random dots, checkerboard
- Upload your own tileable image
- **3D Glasses** draws the object as a plain solid for red and cyan glasses instead of hiding it in a pattern, with no eye tricks needed
- Ten color palettes, plus random ones generated from the seed

### Controls
- **Depth Intensity**, with an **Auto** button that picks a strong setting that should still be comfortable to view
- **Repeat Count**, **Invert Depth**
- **Object Light** lights the hidden object and drops a soft shadow behind it
- **Depth Color** warms what is near and cools what is far
- **Relief** bends the pattern around the shape of the object
- **Outline** draws lines around the object and every shape in the pattern, and carries them on above and below. In the flat picture they all blend together; in 3D the ones on the object stand out
- **Texture Scale**, **Fine Grain**, **Hue Variance**, **Saturation**, **Contrast**
- **Seed** with lock and randomize controls, and **Surprise Me** for a random style and palette
- **Convergence Dots** — alignment guides above the image to help your eyes lock in

### Output
- Render at 720p, 1080p, 1440p, or 4K (plus square and portrait variants)
- Save as PNG
- Fullscreen view

## Usage

1. Pick an object, type some 3D text, or drag your own 3D model or grayscale image (white = near, black = far) onto the canvas.
2. Click **Surprise Me** until you like the pattern, then tweak the sliders.
3. View with the **parallel viewing method**: relax your eyes and look *through* the screen as if focusing on something far behind it. The repeating pattern will shift and a 3D shape will emerge. When the two convergence dots become three, you're aligned.

If the shape is hard to see, turn up **Object Light** and **Depth Color**. For a proper hidden picture, turn both down to zero.

## How It Works

When you fuse a stereogram, each point on the hidden surface is seen at two places in the image, one per eye. Link all of those pairs together and every row of pixels separates into *threads*: chains that hop across the image, one hop per repeat. The 3D shape depends only on how the threads are linked. What color each thread is doesn't matter, as long as it is the same all the way along.

1. **Link.** Work out what each eye sees at every pixel, and keep only the links both eyes agree on.
2. **Thread.** Follow the links outward from the center of the image. Beside a near object there is always some background that only one eye can see. Filling that with a copy of nearby pattern causes false echoes, so it starts new threads of its own. Gaps too thin to hold artwork just continue the pattern around them.
3. **Paint.** Put artwork straight onto the threads: paint one fish at one spot in the picture, and it appears at every other copy of the threads it touches. The object's edge would cut some of those copies in half, so the front layer looks for spots where every copy stays whole. Smooth patterns are blended across the cuts instead.
4. **Weave.** Spread the object's own light and color along the threads. Brightness is held close to constant on each thread because depth perception relies on it, while color is allowed to vary more.

The code is plain JavaScript: `engine.js` (the algorithm), `patterns.js` (artwork), `subjects.js` (built-in objects), `model.js` (3D model files), `glasses.js` (the red and cyan style), `worker.js` and `stereogram.js` (the page). It uses modules, so to run it locally serve the folder with any web server rather than opening the file directly.

## Examples

![A ringed planet hidden in gems](images/planet.jpg)
![A shark hidden in a school of fish](images/shark.jpg)
![A torus knot hidden in leaves](images/knot.jpg)
![A coral ball hidden in liquid silk](images/coral.jpg)
