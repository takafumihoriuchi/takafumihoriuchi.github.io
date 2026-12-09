import {
  ASCII_CELL_WIDTH_RATIO,
  fittedAsciiFontSize,
} from "./ascii-layout.js?v=20260930-2";
import {
  asciiLoadElapsed,
  settledAsciiLoadHolds,
  startAsciiLoadClock,
} from "./ascii-load-clock.js?v=20260930-2";

// Tell the inline guard in the document head that this module is alive, so
// its timeout stops being the thing that decides when the page is shown. It
// is set before anything below can throw: a module that never got this far is
// a module the guard should still be covering for.
document.documentElement.dataset.asciiLoad = "preparing";
const TARGET_SELECTOR = [
  "main h1", "main h2", "main h3", "main h4", "main h5", "main h6",
  "main p", "main figcaption", "main dt", "main dd", "main li",
  "main .work-title", "main .work-desc", "main .works-more__box",
  "footer p", "footer li",
  // The mark at the top of a work page stands outside `main` — it is fixed to
  // the window rather than set in the page — and it arrives with the rest of
  // the writing rather than after it.
  ".home-mark",
].join(", ");
const BLOCK_DESCENDANT_SELECTOR = [
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "figcaption", "dt", "dd",
  ".work-title", ".work-desc", "img", "video", "svg",
].join(", ");
const FRAME_RATE = 12;
const FRAME_INTERVAL = 1000 / FRAME_RATE;
const FORMATION_DURATION = 625;
const REVEAL_START = 140;
const REVEAL_END = 580;
const FORMATION_EASE_POWER = 1.8;
const ELEMENT_STAGGER = 55;
const ADAPTIVE_ASCII_FRAME_COUNT = 3;
const ADAPTIVE_ASCII_DURATION = FRAME_INTERVAL * ADAPTIVE_ASCII_FRAME_COUNT;
const ADAPTIVE_SIGNATURE_COLUMNS = 3;
const ADAPTIVE_SIGNATURE_ROWS = 5;
const ADAPTIVE_SAMPLE_OFFSETS = [0.25, 0.75];
const ADAPTIVE_ALPHA_THRESHOLD = 0.12;
const POC_GRID_COLUMNS = { wide: 72, compact: 48 };
const COMPACT_BREAKPOINT = 480;
const EARLY_GLYPHS = [".", ".", ":", "'"];
const WOBBLE_GLYPHS = [".", ":", "*", "+", "-"];
const IMAGE_GLYPHS = [".", ".", ":", "+", "#", "o"];
const PRINTABLE_ASCII = Array.from(
  { length: 94 },
  (_, index) => String.fromCharCode(index + 33)
);
// The two elements on the site whose edge is drawn rather than written: the
// index control that opens the rest of the list, and the one at the foot of a
// work page that goes back to it. A border cannot be formed by the text
// renderer — that one covers ink, and a border is not ink — so it gets a pass
// of its own. Both are drawn boxes standing on their own in the page, which is
// what makes an edge that simply appears at the end of the formation read as a
// mistake rather than as the last frame.
const OUTLINE_SELECTOR = "main .works-more__box, main .home-button__box";
// Targets that bring their own ground. Everything else on the page is text on
// the page's own background, found by walking up from the element; these two
// are a translucent veil over whatever the page has put behind them, and a
// veil found rather than given would be painted twice — once by the element
// and once by the cover over it — which is a colour that is in neither theme.
const OWN_GROUND_SELECTOR = ".home-mark";
// The one mark on the site that is drawn rather than written: the monogram at
// the head of the band, carried by the stylesheet as a ::before with a mask
// image so it takes the ink of the name beside it. It is ink on the same line
// as that name and belongs to the same formation, but the walk over text
// nodes cannot reach it — a pseudo-element has no node to hand a range and no
// grapheme to measure — so it is collected by shape instead.
const DRAWN_MARK_SELECTOR = ".home-mark__link";
const OUTLINE_GLYPH_LEAD = FRAME_INTERVAL * 3;
const OUTLINE_GLYPHS = { "-": ["-", ".", "-", "~"], "|": ["|", ":", "|", "'"] };
const PREPAINT_CLASS = "ascii-load-pending";
// Measured from the navigation, not from this module: it bounds how long the
// reader spends under the page cover, and the module's own arrival is part of
// that. Matches the inline guard's timeout, which is the same bound written
// for the case where this module never arrives at all.
const READY_DEADLINE = 2500;
const SETTLE_TIMEOUT = 250;
const adaptiveAsciiAtlasCache = new Map();
const drawnMarkImages = new Map();

function clamp(value, minimum = 0, maximum = 1) {
  return Math.min(maximum, Math.max(minimum, value));
}

// Uniform deterministic ranks become later wall-clock timestamps so the
// cumulative visible fraction follows progress^1.8: restrained at first,
// then increasingly quick, while every item still lands by the same deadline.
function acceleratedArrivalTime(progress, start, end) {
  const timeProgress = Math.pow(clamp(progress), 1 / FORMATION_EASE_POWER);
  return start + timeProgress * (end - start);
}

function downsampleAlpha(pixels, width, height) {
  const signature = new Float32Array(
    ADAPTIVE_SIGNATURE_COLUMNS * ADAPTIVE_SIGNATURE_ROWS
  );
  for (let row = 0; row < ADAPTIVE_SIGNATURE_ROWS; row += 1) {
    const firstY = Math.floor(row * height / ADAPTIVE_SIGNATURE_ROWS);
    const lastY = Math.max(
      firstY + 1,
      Math.floor((row + 1) * height / ADAPTIVE_SIGNATURE_ROWS)
    );
    for (let column = 0; column < ADAPTIVE_SIGNATURE_COLUMNS; column += 1) {
      const firstX = Math.floor(column * width / ADAPTIVE_SIGNATURE_COLUMNS);
      const lastX = Math.max(
        firstX + 1,
        Math.floor((column + 1) * width / ADAPTIVE_SIGNATURE_COLUMNS)
      );
      let alpha = 0;
      let samples = 0;
      for (let y = firstY; y < Math.min(lastY, height); y += 1) {
        for (let x = firstX; x < Math.min(lastX, width); x += 1) {
          alpha += pixels[(y * width + x) * 4 + 3];
          samples += 1;
        }
      }
      signature[row * ADAPTIVE_SIGNATURE_COLUMNS + column]
        = samples ? alpha / (samples * 255) : 0;
    }
  }
  return signature;
}

function adaptiveAsciiAtlas(style) {
  const key = [
    style.fontWeight,
    style.fontSize.toFixed(3),
    style.lineHeight.toFixed(3),
    style.fontFamily,
  ].join("|");
  const cached = adaptiveAsciiAtlasCache.get(key);
  if (cached) return cached;

  const scale = 2;
  const cellWidth = style.fontSize * ASCII_CELL_WIDTH_RATIO;
  const cellHeight = style.lineHeight;
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(cellWidth * scale));
  canvas.height = Math.max(1, Math.ceil(cellHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return [];
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.fillStyle = "#fff";
  context.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";

  const candidates = PRINTABLE_ASCII.map((character) => {
    context.clearRect(0, 0, cellWidth, cellHeight);
    context.fillText(character, cellWidth / 2, cellHeight * 0.72);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    return {
      character,
      signature: downsampleAlpha(pixels, canvas.width, canvas.height),
    };
  });
  const atlas = { candidates, matches: new Map() };
  adaptiveAsciiAtlasCache.set(key, atlas);
  return atlas;
}

function binarySignatureKey(signature) {
  let key = 0;
  signature.forEach((alpha) => {
    key = (key << 1) | (alpha >= ADAPTIVE_ALPHA_THRESHOLD ? 1 : 0);
  });
  return key;
}

function closestAdaptiveCharacters(targetSignature, atlas) {
  if (!atlas.candidates?.length) return [];
  const signatureKey = binarySignatureKey(targetSignature);
  const cached = atlas.matches.get(signatureKey);
  if (cached) return cached;

  const closest = [];
  atlas.candidates.forEach((candidate, candidateIndex) => {
    let score = candidateIndex * 0.000000001;
    for (let index = 0; index < targetSignature.length; index += 1) {
      const targetInk = targetSignature[index] >= ADAPTIVE_ALPHA_THRESHOLD;
      const candidateInk = candidate.signature[index] >= ADAPTIVE_ALPHA_THRESHOLD;
      const difference = targetSignature[index] - candidate.signature[index];
      score += (targetInk === candidateInk ? 0 : 1)
        + difference * difference * 0.05;
    }
    const result = { character: candidate.character, score };
    const insertAt = closest.findIndex((item) => score < item.score);
    if (insertAt < 0) closest.push(result);
    else closest.splice(insertAt, 0, result);
    if (closest.length > ADAPTIVE_ASCII_FRAME_COUNT) closest.pop();
  });
  const characters = closest.map((item) => item.character);
  atlas.matches.set(signatureKey, characters);
  return characters;
}

function hashString(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function noise(seed, salt = 0) {
  let value = (seed + Math.imul(salt + 1, 0x9e3779b1)) >>> 0;
  value ^= value >>> 16;
  value = Math.imul(value, 0x21f0aaad);
  value ^= value >>> 15;
  value = Math.imul(value, 0x735a2d97);
  value ^= value >>> 15;
  return (value >>> 0) / 4294967296;
}

function shuffledRevealTimes(glyphs, seed) {
  const order = glyphs.map((_, index) => index);
  for (let index = order.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(noise(seed, index) * (index + 1));
    [order[index], order[swapIndex]] = [order[swapIndex], order[index]];
  }

  const denominator = Math.max(1, order.length - 1);
  order.forEach((glyphIndex, rank) => {
    const evenProgress = rank / denominator;
    const jitter = (noise(seed, glyphIndex + 1000) - 0.5) / denominator;
    glyphs[glyphIndex].revealAt = acceleratedArrivalTime(
      evenProgress + jitter,
      REVEAL_START,
      REVEAL_END
    );
  });
}

function textNodesWithin(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      return node.nodeValue?.trim()
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_REJECT;
    },
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  return nodes;
}

/* The shape the stylesheet drew the mark with, named rather than reproduced.
   Reading it back out of the mask declaration is what keeps the drawing in one
   place: change the monogram in style.css and the formation changes with it,
   because this asks the page what the mark is instead of holding a second copy
   of the answer. */
function drawnMarkSource(host) {
  const style = getComputedStyle(host, "::before");
  if (!style || style.content === "none") return null;
  const declared = style.maskImage && style.maskImage !== "none"
    ? style.maskImage
    : style.webkitMaskImage;
  const url = /^url\((.*)\)$/s.exec(declared || "")?.[1];
  return url ? url.replace(/^["']|["']$/g, "") : null;
}

/* Where the browser put that ::before, worked out rather than measured, since
   there is no node to ask. It is the first item of a centred inline flex row:
   it stands at the inline start of the host's content box and centred across
   it. `direction` is what decides which edge that start is — on the Arabic
   pages the name runs the other way and the mark leads it from the right. */
function drawnMarkBox(host, width, height) {
  const style = getComputedStyle(host);
  const rect = host.getBoundingClientRect();
  const inset = (side) => (parseFloat(style[`border${side}Width`]) || 0)
    + (parseFloat(style[`padding${side}`]) || 0);
  const top = rect.top + inset("Top");
  const bottom = rect.bottom - inset("Bottom");
  return {
    left: style.direction === "rtl"
      ? rect.right - inset("Right") - width
      : rect.left + inset("Left"),
    top: top + (bottom - top - height) / 2,
  };
}

function drawnMarkGlyphs(element, bounds) {
  const glyphs = [];
  for (const host of element.querySelectorAll(DRAWN_MARK_SELECTOR)) {
    const source = drawnMarkSource(host);
    const image = source && drawnMarkImages.get(source);
    if (!image) continue;
    const before = getComputedStyle(host, "::before");
    const width = parseFloat(before.width);
    const height = parseFloat(before.height);
    // A browser that answers `auto` here has not said where the mark is, and a
    // mark formed in the wrong place is worse than one that waits for the
    // cover to lift.
    if (!(width > 0) || !(height > 0)) continue;
    const box = drawnMarkBox(host, width, height);
    glyphs.push({
      character: "",
      image,
      x: box.left - bounds.left,
      y: box.top - bounds.top,
      width,
      height,
    });
  }
  return glyphs;
}

function decodedImage(source) {
  return new Promise((resolve) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", () => resolve(null), { once: true });
    image.src = source;
  });
}

/* Decodes every drawn mark on the page before anything is measured. The mask a
   renderer builds is one synchronous pass — it has to be, since the page is
   already under its cover by then — so a mark that has not arrived by that
   moment is a mark the formation goes without. That is not a failure state:
   the stylesheet still draws it, and it appears when the cover lifts, which is
   what it did before this pass existed. */
async function loadDrawnMarks() {
  const sources = new Set();
  for (const host of document.querySelectorAll(DRAWN_MARK_SELECTOR)) {
    const source = drawnMarkSource(host);
    if (source && !drawnMarkImages.has(source)) sources.add(source);
  }
  await Promise.all([...sources].map(async (source) => {
    const image = await decodedImage(source);
    if (image) drawnMarkImages.set(source, image);
  }));
}

function collectGlyphs(element) {
  const bounds = element.getBoundingClientRect();
  const locale = element.closest("[lang]")?.lang || document.documentElement.lang;
  const segmenter = new Intl.Segmenter(locale, { granularity: "grapheme" });
  const range = document.createRange();
  const glyphs = [];

  for (const node of textNodesWithin(element)) {
    for (const item of segmenter.segment(node.nodeValue)) {
      if (!item.segment.trim()) continue;
      range.setStart(node, item.index);
      range.setEnd(node, item.index + item.segment.length);
      const rect = range.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      glyphs.push({
        character: item.segment,
        x: rect.left - bounds.left,
        y: rect.top - bounds.top,
        width: rect.width,
        height: rect.height,
      });
    }
  }
  range.detach();
  // Appended, not interleaved: from here the mark is one more glyph, and the
  // shuffle, the cell grid, the character its own gradient chooses and the
  // window that opens when it lands all treat it exactly as they treat a
  // letter. Order carries no meaning — the reveal times are shuffled.
  glyphs.push(...drawnMarkGlyphs(element, bounds));
  return glyphs;
}

function canvasFont(style) {
  return [
    style.fontStyle,
    style.fontVariant,
    style.fontWeight,
    style.fontStretch,
    style.fontSize,
    style.fontFamily,
  ].filter(Boolean).join(" ");
}

function findBackground(element) {
  let current = element;
  while (current) {
    const color = getComputedStyle(current).backgroundColor;
    if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") {
      return color;
    }
    current = current.parentElement;
  }
  return getComputedStyle(document.documentElement).backgroundColor;
}

function referenceAsciiStyle() {
  const hero = document.querySelector(
    'ascii-hero:not([data-placement="footer"])'
  );
  const canvas = hero?.querySelector(".ascii-hero__canvas");
  const style = canvas ? getComputedStyle(canvas) : null;
  const sourceFontSize = parseFloat(style?.fontSize) || 8;
  const sourceLineHeight = parseFloat(style?.lineHeight);
  const lineHeightRatio = Number.isFinite(sourceLineHeight)
    ? sourceLineHeight / sourceFontSize
    : 1.08;
  const width = hero?.clientWidth || document.querySelector("main")?.clientWidth || 0;
  const columns = width < COMPACT_BREAKPOINT
    ? POC_GRID_COLUMNS.compact
    : POC_GRID_COLUMNS.wide;
  const fontSize = width ? fittedAsciiFontSize(width, columns) : sourceFontSize;
  return {
    element: canvas,
    color: hero ? getComputedStyle(hero).color : "currentColor",
    fontFamily: style?.fontFamily || "ui-monospace, monospace",
    fontSize,
    fontWeight: style?.fontWeight || "500",
    lineHeight: fontSize * lineHeightRatio,
  };
}

class AsciiTextReveal {
  constructor(element, index, options = {}) {
    this.element = element;
    this.index = index;
    // Running backwards is the same formation read from the far end: elapsed
    // is walked from FORMATION_DURATION down to zero, so every grapheme closes
    // over in the reverse of the order it opened in and the particles thin out
    // to the sparse punctuation they started from. Nothing in render() knows
    // which way time is going.
    this.reverse = Boolean(options.reverse);
    // The ground the cover is painted with. Normally found by walking up from
    // the element, which is right for text sitting on the page. An element
    // whose own background is part of what is being animated has to hand its
    // ground in instead: found, it would be painted twice — once by the
    // element and once by the canvas over it — and a translucent value
    // painted over itself is a colour that was never in the design.
    this.givenBackground = options.background || null;
    this.duration = options.duration || FORMATION_DURATION;
    this.seed = hashString(`${location.pathname}:${index}:${element.textContent}`);
    this.delay = this.reverse ? 0 : Math.floor(noise(this.seed, 701) * ELEMENT_STAGGER);
    this.elapsed = -this.delay;
    this.lastRender = -Infinity;
    this.frame = null;
    this.complete = false;
    this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.onMotionChange = () => {
      if (this.motion.matches) this.finish("reduced-motion");
    };
  }

  start() {
    if (this.prepare()) this.begin();
  }

  /* Everything that has to happen before the clock starts. Measuring the
     element, walking its graphemes and rasterizing the atlas is the expensive
     half, and it used to happen inside the formation it was preparing for.
     The cover is left painted at its first frame, so the page can be
     uncovered from here without the semantic DOM showing through. */
  prepare() {
    if (this.motion.matches) {
      this.element.dataset.asciiRevealState = "reduced-motion";
      return false;
    }

    this.element.classList.add("ascii-text-reveal");
    this.canvas = document.createElement("canvas");
    this.canvas.className = "ascii-text-reveal__canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.element.append(this.canvas);
    this.context = this.canvas.getContext("2d");
    if (!this.context) {
      this.finish("error");
      return false;
    }

    this.rebuild();
    if (!this.glyphs.length || !this.particles.length) {
      this.finish("empty");
      return false;
    }

    this.element.dataset.asciiRevealState = this.reverse ? "dissolving" : "running";
    this.motion.addEventListener("change", this.onMotionChange);
    // A box on its way out is being collapsed by the stylesheet at the same
    // time. Re-measuring it would shrink the drawing with the layout, which is
    // the one thing the drawing must not do — so the geometry is taken once
    // and kept.
    if (!this.reverse) {
      this.resizeObserver = new ResizeObserver(() => this.rebuild());
      this.resizeObserver.observe(this.element);
      if (this.referenceAscii.element) {
        this.resizeObserver.observe(this.referenceAscii.element);
      }
    }
    this.render();
    return true;
  }

  /* Joins the page clock and runs. Separate from prepare() so that every
     renderer on the page reads the same origin, whatever it cost to build. */
  begin() {
    if (this.complete || !this.canvas) return;
    if (this.reverse) {
      this.startedAt = performance.now();
      this.elapsed = FORMATION_DURATION;
    } else {
      this.elapsed = asciiLoadElapsed() - this.delay;
      if (this.elapsed >= FORMATION_DURATION) {
        this.finish("complete");
        return;
      }
    }
    this.render();
    this.schedule();
  }

  rebuild() {
    if (!this.canvas || this.complete) return;
    const bounds = this.element.getBoundingClientRect();
    const width = Math.max(1, bounds.width);
    const height = Math.max(1, bounds.height);
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.ceil(width * scale);
    this.canvas.height = Math.ceil(height * scale);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.context.setTransform(scale, 0, 0, scale, 0, 0);

    this.width = width;
    this.height = height;
    this.scale = scale;
    this.style = getComputedStyle(this.element);
    this.referenceAscii = referenceAsciiStyle();
    this.foreground = this.referenceAscii.color;
    this.background = this.givenBackground || findBackground(this.element);
    this.glyphs = collectGlyphs(this.element);
    shuffledRevealTimes(this.glyphs, this.seed);
    this.prepareMask();
    this.prepareParticles();
    this.render();
  }

  prepareMask() {
    const mask = document.createElement("canvas");
    mask.width = this.canvas.width;
    mask.height = this.canvas.height;
    const context = mask.getContext("2d", { willReadFrequently: true });
    context.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    context.fillStyle = "#fff";
    context.font = canvasFont(this.style);
    context.textBaseline = "alphabetic";
    context.direction = this.style.direction;
    if ("letterSpacing" in context) context.letterSpacing = this.style.letterSpacing;

    for (const glyph of this.glyphs) {
      // A drawn mark has no baseline and no metrics to centre against: its ink
      // is the shape itself, laid into the mask over the box the layout gave
      // it. Only the alpha channel is read back, so the colour inside the
      // shape does not matter — which is the same reason the stylesheet
      // carries it as a mask rather than as a picture.
      if (glyph.image) {
        context.drawImage(glyph.image, glyph.x, glyph.y, glyph.width, glyph.height);
        continue;
      }
      const metrics = context.measureText(glyph.character);
      const ascent = metrics.actualBoundingBoxAscent || parseFloat(this.style.fontSize) * 0.8;
      const descent = metrics.actualBoundingBoxDescent || parseFloat(this.style.fontSize) * 0.2;
      const inkHeight = ascent + descent;
      glyph.drawX = glyph.x + (metrics.actualBoundingBoxLeft || 0);
      glyph.baseline = glyph.y + (glyph.height - inkHeight) / 2 + ascent;
      context.fillText(glyph.character, glyph.drawX, glyph.baseline);
    }
    this.mask = context.getImageData(0, 0, mask.width, mask.height).data;
  }

  alphaAt(x, y) {
    const pixelX = Math.floor(clamp(x, 0, this.width - 1) * this.scale);
    const pixelY = Math.floor(clamp(y, 0, this.height - 1) * this.scale);
    return this.mask[(pixelY * this.canvas.width + pixelX) * 4 + 3] || 0;
  }

  particleCharacter(x, y, seed) {
    const step = 1.5;
    const horizontal = this.alphaAt(x + step, y) - this.alphaAt(x - step, y);
    const vertical = this.alphaAt(x, y + step) - this.alphaAt(x, y - step);
    if (Math.abs(horizontal) + Math.abs(vertical) < 55) {
      return noise(seed, 31) > 0.55 ? "." : "+";
    }
    const angle = Math.atan2(-horizontal, vertical);
    const eighth = Math.round(angle / (Math.PI / 4));
    return ["-", "/", "|", "\\", "-", "/", "|", "\\"][(eighth + 8) % 8];
  }

  cellInk(x, y, width, height) {
    let maximum = 0;
    for (const offsetY of [-0.42, 0, 0.42]) {
      for (const offsetX of [-0.45, -0.22, 0, 0.22, 0.45]) {
        maximum = Math.max(
          maximum,
          this.alphaAt(x + width * offsetX, y + height * offsetY)
        );
      }
    }
    return maximum;
  }

  cellSignature(x, y, width, height) {
    const signature = new Float32Array(
      ADAPTIVE_SIGNATURE_COLUMNS * ADAPTIVE_SIGNATURE_ROWS
    );
    const left = x - width / 2;
    const top = y - height / 2;
    for (let row = 0; row < ADAPTIVE_SIGNATURE_ROWS; row += 1) {
      for (let column = 0; column < ADAPTIVE_SIGNATURE_COLUMNS; column += 1) {
        let alpha = 0;
        let samples = 0;
        for (const offsetY of ADAPTIVE_SAMPLE_OFFSETS) {
          for (const offsetX of ADAPTIVE_SAMPLE_OFFSETS) {
            const sampleX = left
              + (column + offsetX) * width / ADAPTIVE_SIGNATURE_COLUMNS;
            const sampleY = top
              + (row + offsetY) * height / ADAPTIVE_SIGNATURE_ROWS;
            alpha += this.alphaAt(sampleX, sampleY);
            samples += 1;
          }
        }
        signature[row * ADAPTIVE_SIGNATURE_COLUMNS + column]
          = alpha / (samples * 255);
      }
    }
    return signature;
  }

  prepareParticles() {
    this.asciiSize = this.referenceAscii.fontSize;
    const cellWidth = this.asciiSize * ASCII_CELL_WIDTH_RATIO;
    const cellHeight = this.referenceAscii.lineHeight;
    const adaptiveAtlas = adaptiveAsciiAtlas(this.referenceAscii);
    const particles = [];

    this.glyphs.forEach((glyph, glyphIndex) => {
      const firstColumn = Math.floor(glyph.x / cellWidth);
      const lastColumn = Math.ceil((glyph.x + glyph.width) / cellWidth);
      const firstRow = Math.floor(glyph.y / cellHeight);
      const lastRow = Math.ceil((glyph.y + glyph.height) / cellHeight);
      for (let row = firstRow; row <= lastRow; row += 1) {
        for (let column = firstColumn; column <= lastColumn; column += 1) {
          const targetX = (column + 0.5) * cellWidth;
          const sampleY = (row + 0.5) * cellHeight;
          const targetY = (row + 0.72) * cellHeight;
          if (this.cellInk(targetX, sampleY, cellWidth, cellHeight) < 18) continue;
          const particleSeed = hashString(`${this.seed}:${glyphIndex}:${column}:${row}`);
          const targetSignature = this.cellSignature(
            targetX,
            sampleY,
            cellWidth,
            cellHeight
          );
          particles.push({
            glyphIndex,
            targetX,
            targetY,
            seed: particleSeed,
            bornAt: acceleratedArrivalTime(
              noise(particleSeed, 3),
              -30,
              Math.min(380, Math.max(90, glyph.revealAt - 30)) - 30
            ),
            strokeCharacter: this.particleCharacter(targetX, targetY, particleSeed),
            adaptiveCharacters: closestAdaptiveCharacters(
              targetSignature,
              adaptiveAtlas
            ),
          });
        }
      }
    });
    this.particles = particles;
  }

  schedule() {
    if (this.frame || this.complete) return;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  tick(time) {
    this.frame = null;
    if (this.complete) return;
    const progress = this.reverse
      ? clamp((time - this.startedAt) / this.duration)
      : 0;
    this.elapsed = this.reverse
      ? FORMATION_DURATION * (1 - progress)
      : asciiLoadElapsed(time) - this.delay;

    if (time - this.lastRender >= FRAME_INTERVAL) {
      this.render();
      this.lastRender = time;
    }

    if (this.reverse) {
      if (progress >= 1) this.finish("dissolved");
      else this.schedule();
      return;
    }
    if (this.elapsed >= FORMATION_DURATION) this.finish("complete");
    else this.schedule();
  }

  render() {
    if (!this.context || this.complete) return;
    const elapsed = Math.max(0, this.elapsed);
    const context = this.context;
    context.save();
    context.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
    context.fillStyle = this.background;
    context.fillRect(0, 0, this.width, this.height);

    context.fillStyle = this.foreground;
    context.font = `${this.referenceAscii.fontWeight} ${this.asciiSize}px `
      + this.referenceAscii.fontFamily;
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
    context.direction = "ltr";
    for (const particle of this.particles) {
      const glyph = this.glyphs[particle.glyphIndex];
      if (elapsed >= glyph.revealAt || elapsed < particle.bornAt) continue;
      const age = elapsed - particle.bornAt;
      const beat = Math.floor(elapsed / FRAME_INTERVAL)
        + Math.floor(noise(particle.seed, 12) * 3);
      if (age < 90 && noise(particle.seed, beat + 200) < 0.28) continue;

      let character;
      if (elapsed >= glyph.revealAt - ADAPTIVE_ASCII_DURATION) {
        const framesUntilReveal = Math.max(
          1,
          Math.ceil((glyph.revealAt - elapsed) / FRAME_INTERVAL)
        );
        const candidateIndex = Math.min(
          particle.adaptiveCharacters.length - 1,
          framesUntilReveal - 1
        );
        character = particle.adaptiveCharacters[candidateIndex]
          || particle.strokeCharacter;
      } else if (age < 95) {
        character = EARLY_GLYPHS[
          Math.floor(noise(particle.seed, beat + 20) * EARLY_GLYPHS.length)
        ];
      } else {
        const choices = [...WOBBLE_GLYPHS, particle.strokeCharacter];
        character = choices[
          Math.floor(noise(particle.seed, beat + 40) * choices.length)
        ];
      }
      context.globalAlpha = 1;
      context.fillText(character, particle.targetX, particle.targetY);
    }

    // Each completed grapheme opens a transparent window in the cover canvas.
    // The pixels seen through it belong to the untouched semantic DOM below,
    // including the browser's native shaping and antialiasing.
    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = 1;
    for (const glyph of this.glyphs) {
      if (elapsed < glyph.revealAt) continue;
      context.fillRect(
        Math.floor(glyph.x) - 1,
        Math.floor(glyph.y) - 1,
        Math.ceil(glyph.width) + 2,
        Math.ceil(glyph.height) + 2
      );
    }
    context.restore();
  }

  finish(state) {
    if (this.complete) return;
    this.complete = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.resizeObserver?.disconnect();
    this.motion.removeEventListener("change", this.onMotionChange);
    this.canvas?.remove();
    this.element.classList.remove("ascii-text-reveal");
    this.element.dataset.asciiRevealState = state;
  }
}

class AsciiImageReveal {
  constructor(element, index, layer) {
    this.element = element;
    this.layer = layer;
    this.seed = hashString(`${location.pathname}:image:${index}:${element.currentSrc || element.src}`);
    this.delay = Math.floor(noise(this.seed, 911) * ELEMENT_STAGGER);
    this.elapsed = -this.delay;
    this.lastRender = -Infinity;
    this.frame = null;
    this.complete = false;
    this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.onMotionChange = () => {
      if (this.motion.matches) this.finish("reduced-motion");
    };
  }

  start() {
    if (this.prepare()) this.begin();
  }

  prepare() {
    if (this.complete || this.canvas || this.motion.matches) return false;
    const bounds = this.element.getBoundingClientRect();
    if (!bounds.width || !bounds.height) {
      this.finish("empty");
      return false;
    }

    this.canvas = document.createElement("canvas");
    this.canvas.className = "ascii-image-reveal__canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.layer.append(this.canvas);
    this.context = this.canvas.getContext("2d");
    if (!this.context) {
      this.finish("error");
      return false;
    }

    this.motion.addEventListener("change", this.onMotionChange);
    this.element.dataset.asciiRevealState = "running";
    this.rebuild();
    this.render();
    return true;
  }

  begin() {
    if (this.complete || !this.canvas) return;
    this.elapsed = asciiLoadElapsed() - this.delay;
    if (this.elapsed >= FORMATION_DURATION) {
      this.finish("complete");
      return;
    }
    this.render();
    this.schedule();
  }

  rebuild() {
    if (!this.canvas || this.complete) return;
    const bounds = this.element.getBoundingClientRect();
    const width = Math.max(1, bounds.width);
    const height = Math.max(1, bounds.height);
    const scale = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.ceil(width * scale);
    this.canvas.height = Math.ceil(height * scale);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.canvas.style.left = `${bounds.left}px`;
    this.canvas.style.top = `${bounds.top}px`;
    this.canvas.style.borderRadius = getComputedStyle(this.element).borderRadius;
    this.context.setTransform(scale, 0, 0, scale, 0, 0);

    this.width = width;
    this.height = height;
    this.scale = scale;
    this.referenceAscii = referenceAsciiStyle();
    this.foreground = this.referenceAscii.color;
    this.background = findBackground(this.element);
    this.prepareCells();
  }

  prepareCells() {
    const cellWidth = this.referenceAscii.fontSize * ASCII_CELL_WIDTH_RATIO;
    const cellHeight = this.referenceAscii.lineHeight;
    const columns = Math.ceil(this.width / cellWidth);
    const rows = Math.ceil(this.height / cellHeight);
    this.cells = [];
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const seed = hashString(`${this.seed}:${column}:${row}`);
        this.cells.push({
          x: column * cellWidth,
          y: row * cellHeight,
          drawX: (column + 0.18) * cellWidth,
          drawY: (row + 0.78) * cellHeight,
          width: cellWidth + 1,
          height: cellHeight + 1,
          bornAt: acceleratedArrivalTime(noise(seed, 3), -25, 225),
          revealAt: acceleratedArrivalTime(
            noise(seed, 7),
            REVEAL_START,
            REVEAL_END
          ),
          seed,
        });
      }
    }
  }

  schedule() {
    if (this.frame || this.complete) return;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  tick(time) {
    this.frame = null;
    if (this.complete) return;
    this.elapsed = asciiLoadElapsed(time) - this.delay;
    if (time - this.lastRender >= FRAME_INTERVAL) {
      this.render();
      this.lastRender = time;
    }
    if (this.elapsed >= FORMATION_DURATION) this.finish("complete");
    else this.schedule();
  }

  render() {
    if (!this.context || this.complete) return;
    const bounds = this.element.getBoundingClientRect();
    if (Math.abs(bounds.width - this.width) > 0.5 || Math.abs(bounds.height - this.height) > 0.5) {
      this.rebuild();
    } else {
      this.canvas.style.left = `${bounds.left}px`;
      this.canvas.style.top = `${bounds.top}px`;
    }

    const elapsed = Math.max(0, this.elapsed);
    const context = this.context;
    context.save();
    context.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    context.globalCompositeOperation = "source-over";
    context.globalAlpha = 1;
    context.fillStyle = this.background;
    context.fillRect(0, 0, this.width, this.height);
    context.fillStyle = this.foreground;
    context.font = `${this.referenceAscii.fontWeight} ${this.referenceAscii.fontSize}px `
      + this.referenceAscii.fontFamily;
    context.textBaseline = "alphabetic";

    const beat = Math.floor(elapsed / FRAME_INTERVAL);
    for (const cell of this.cells) {
      if (elapsed >= cell.revealAt) continue;
      if (elapsed >= cell.bornAt) {
        const character = IMAGE_GLYPHS[
          Math.floor(noise(cell.seed, beat + 40) * IMAGE_GLYPHS.length)
        ];
        context.fillText(character, cell.drawX, cell.drawY);
      }
    }

    context.globalCompositeOperation = "destination-out";
    for (const cell of this.cells) {
      if (elapsed < cell.revealAt) continue;
      context.fillRect(cell.x, cell.y, cell.width, cell.height);
    }
    context.restore();
  }

  finish(state) {
    if (this.complete) return;
    this.complete = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.motion.removeEventListener("change", this.onMotionChange);
    this.canvas?.remove();
    this.element.dataset.asciiRevealState = state;
  }
}

/* Forms an element's border the way the renderer above forms its text: in a
 * shuffled order, a piece at a time, each piece standing as an ASCII glyph for
 * three frames before the line itself lands there.
 *
 * It is a separate pass because the text renderer works from a mask of ink and
 * a border is not ink — it lies outside the box that renderer covers, and its
 * corners are arcs rather than glyphs. The two share the clock, the cell grid
 * and the shuffle, so the edge and the word form as one thing.
 *
 * The last frame is the border itself, stroked along the same rounded path the
 * stylesheet would draw, clipped to the pieces that have landed. That is what
 * makes the hand-off invisible: when the canvas goes, what replaces it is
 * already what was on screen.
 */
class AsciiOutlineReveal {
  constructor(element, index) {
    this.element = element;
    this.seed = hashString(`${location.pathname}:outline:${index}`);
    this.elapsed = 0;
    this.lastRender = -Infinity;
    this.frame = null;
    this.complete = false;
    this.motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.onMotionChange = () => {
      if (this.motion.matches) this.finish("reduced-motion");
    };
  }

  start() {
    if (this.prepare()) this.begin();
  }

  prepare() {
    if (this.motion.matches) {
      this.element.dataset.asciiOutlineState = "reduced-motion";
      return false;
    }

    // Read the edge before the class hides it: from here on the stylesheet is
    // holding the real border at transparent, and asking it what colour the
    // border is would return the answer to a different question.
    const style = getComputedStyle(this.element);
    this.border = {
      top: parseFloat(style.borderTopWidth) || 0,
      right: parseFloat(style.borderRightWidth) || 0,
      bottom: parseFloat(style.borderBottomWidth) || 0,
      left: parseFloat(style.borderLeftWidth) || 0,
      radius: parseFloat(style.borderTopLeftRadius) || 0,
      colour: style.borderTopColor,
    };
    if (!(this.border.top || this.border.right || this.border.bottom || this.border.left)) {
      this.element.dataset.asciiOutlineState = "no-border";
      return false;
    }

    this.element.classList.add("ascii-outline-reveal");
    this.canvas = document.createElement("canvas");
    this.canvas.className = "ascii-outline-reveal__canvas";
    this.canvas.setAttribute("aria-hidden", "true");
    this.element.append(this.canvas);
    this.context = this.canvas.getContext("2d");
    if (!this.context) {
      this.finish("error");
      return false;
    }

    this.rebuild();
    if (!this.cells.length) {
      this.finish("empty");
      return false;
    }

    this.element.dataset.asciiOutlineState = "running";
    this.motion.addEventListener("change", this.onMotionChange);
    this.resizeObserver = new ResizeObserver(() => this.rebuild());
    this.resizeObserver.observe(this.element);
    this.render();
    return true;
  }

  begin() {
    if (this.complete || !this.canvas) return;
    this.elapsed = asciiLoadElapsed();
    if (this.elapsed >= FORMATION_DURATION) {
      this.finish("complete");
      return;
    }
    this.render();
    this.schedule();
  }

  rebuild() {
    if (!this.canvas || this.complete) return;
    // The canvas covers the border box, which is one border width outside the
    // box the stylesheet positions it in.
    const bounds = this.element.getBoundingClientRect();
    const width = Math.max(1, bounds.width);
    const height = Math.max(1, bounds.height);
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.ceil(width * scale);
    this.canvas.height = Math.ceil(height * scale);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.canvas.style.left = `${-this.border.left}px`;
    this.canvas.style.top = `${-this.border.top}px`;
    this.context.setTransform(scale, 0, 0, scale, 0, 0);
    this.width = width;
    this.height = height;
    this.scale = scale;
    this.ascii = referenceAsciiStyle();
    this.buildCells();
    this.buildPath();
    this.render();
  }

  buildCells() {
    const cellWidth = this.ascii.fontSize * ASCII_CELL_WIDTH_RATIO;
    const cellHeight = this.ascii.lineHeight;
    const cells = [];
    const add = (x, y, width, height, glyph) => cells.push({
      x, y, width, height, glyph,
      centreX: x + width / 2,
      centreY: y + height / 2,
      seed: hashString(`${this.seed}:${cells.length}`),
    });

    for (let x = 0; x < this.width; x += cellWidth) {
      const width = Math.min(cellWidth, this.width - x);
      if (this.border.top) add(x, 0, width, this.border.top, "-");
      if (this.border.bottom) {
        add(x, this.height - this.border.bottom, width, this.border.bottom, "-");
      }
    }
    for (let y = 0; y < this.height; y += cellHeight) {
      const height = Math.min(cellHeight, this.height - y);
      if (this.border.left) add(0, y, this.border.left, height, "|");
      if (this.border.right) {
        add(this.width - this.border.right, y, this.border.right, height, "|");
      }
    }

    shuffledRevealTimes(cells, this.seed);
    this.cells = cells;
  }

  buildPath() {
    const inset = this.border.top / 2;
    const path = new Path2D();
    const width = Math.max(0, this.width - this.border.top);
    const height = Math.max(0, this.height - this.border.top);
    const radius = Math.max(0, this.border.radius - inset);
    if (typeof path.roundRect === "function") {
      path.roundRect(inset, inset, width, height, radius);
    } else {
      path.rect(inset, inset, width, height);
    }
    this.path = path;
  }

  schedule() {
    if (this.frame || this.complete) return;
    this.frame = requestAnimationFrame((time) => this.tick(time));
  }

  tick(time) {
    this.frame = null;
    if (this.complete) return;
    this.elapsed = asciiLoadElapsed(time);
    if (time - this.lastRender >= FRAME_INTERVAL) {
      this.render();
      this.lastRender = time;
    }
    if (this.elapsed >= FORMATION_DURATION) this.finish("complete");
    else this.schedule();
  }

  render() {
    if (!this.context || this.complete) return;
    const elapsed = Math.max(0, this.elapsed);
    const context = this.context;
    context.save();
    context.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    context.clearRect(0, 0, this.width, this.height);
    context.strokeStyle = this.border.colour;
    context.lineWidth = this.border.top || 1;
    context.fillStyle = this.ascii.color;
    context.font = `${this.ascii.fontWeight} ${this.ascii.fontSize}px `
      + this.ascii.fontFamily;
    context.textAlign = "center";
    context.textBaseline = "middle";

    for (const cell of this.cells) {
      if (elapsed >= cell.revealAt) {
        context.save();
        context.beginPath();
        context.rect(cell.x, cell.y, cell.width, cell.height);
        context.clip();
        context.stroke(this.path);
        context.restore();
      } else if (elapsed >= cell.revealAt - OUTLINE_GLYPH_LEAD) {
        const choices = OUTLINE_GLYPHS[cell.glyph];
        const beat = Math.floor(elapsed / FRAME_INTERVAL);
        context.fillText(
          choices[Math.floor(noise(cell.seed, beat) * choices.length)],
          cell.centreX,
          cell.centreY
        );
      }
    }
    context.restore();
  }

  finish(state) {
    if (this.complete) return;
    this.complete = true;
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.resizeObserver?.disconnect();
    this.motion.removeEventListener("change", this.onMotionChange);
    this.canvas?.remove();
    this.element.classList.remove("ascii-outline-reveal");
    this.element.dataset.asciiOutlineState = state;
  }
}

/* Runs the formation backwards over one element: it starts as the page has it
 * and comes apart into the same ASCII the page was built out of. The caller is
 * responsible for the element being gone by the end — this leaves the canvas
 * behind only until the last frame, and what is underneath is the untouched
 * DOM it was covering.
 *
 * Returns the instance so a caller that changes its mind can finish() it.
 */
export function asciiDissolve(element, options = {}) {
  const instance = new AsciiTextReveal(element, options.index ?? 0, {
    ...options,
    reverse: true,
  });
  instance.start();
  return instance;
}

function revealableTextElements() {
  return [...document.querySelectorAll(TARGET_SELECTOR)].filter((element) => {
    if (element.closest("ascii-hero")) return false;
    if (!element.textContent?.trim()) return false;
    if (element.matches("li") && element.querySelector(BLOCK_DESCENDANT_SELECTOR)) {
      return false;
    }
    return true;
  });
}

function afterDelay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function afterPageLoad() {
  if (document.readyState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    window.addEventListener("load", resolve, { once: true });
  });
}

function afterOneFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function afterTwoFrames() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  });
}

function whenVisible() {
  if (!document.hidden) return Promise.resolve();
  return new Promise((resolve) => {
    const onChange = () => {
      if (document.hidden) return;
      document.removeEventListener("visibilitychange", onChange);
      resolve();
    };
    document.addEventListener("visibilitychange", onChange);
  });
}

/* Resolves once the page is actually being drawn. A tab in the background
   gets no animation frames at all, so a formation started in one is a
   formation nobody ever sees: it would sit at its first frame until the
   reader came to the tab, and then find the clock long past its deadline and
   finish every cover in a single step. That is most of what this whole change
   is about, and it is why there is no deadline here — a page nobody is
   looking at is a page in no hurry.

   Two things say the page is being drawn and either will do: the tab
   reporting itself visible, or a frame arriving. The frame is the stronger
   evidence, being the thing the formation is made of, and racing it means an
   embedding that misreports its visibility cannot leave the covers standing
   over a page that is on screen. */
function whenDrawable() {
  return Promise.race([afterOneFrame(), whenVisible()]);
}

/* What the reveal is waiting for before it measures anything.
 *
 * The fonts are waited for, because every cover is a grid of cells laid over
 * the boxes real graphemes occupy, and one measured against a fallback face is
 * a cover standing beside the words it is meant to be over. On every page but
 * one no font is asked for over the network and this settles locally. The
 * Japanese index is the one: its introduction is set in a face made for it
 * (style.css, "TH Grid"), and that is a request that can hang. So the fonts
 * share the deadline below. Past it the reveal measures the fallback face,
 * which holds the same full-width cell; only the few Latin words in that one
 * paragraph can stand a little off their cover.
 *
 * The drawn marks are waited for on the same terms and for the same reason:
 * the stylesheet carries them as data URIs, so they settle locally too, and a
 * shape that arrives after the mask is built is a shape left out of the
 * formation.
 *
 * The rest is bounded: the load event and whatever registered a hold — the
 * hero's scene, so the drawing and the words still form as one thing. These
 * are the ones that can hang on a bad connection, and what they hold up is
 * the reader in front of a covered page. The deadline is counted from the
 * navigation rather than from here, because this module's own arrival is part
 * of that wait; past it the reveal goes ahead with what it has. */
function whenPageIsReady() {
  const remaining = Math.max(0, READY_DEADLINE - performance.now());
  return Promise.all([
    Promise.race([document.fonts.ready, afterDelay(remaining)]),
    loadDrawnMarks(),
    Promise.race([
      Promise.all([afterPageLoad(), settledAsciiLoadHolds()]),
      afterDelay(remaining),
    ]),
  ]);
}

async function initialize() {
  // A reader who asked for less motion gets no formation, so the cover has
  // nothing to protect and the wait below buys nothing: show the page. Every
  // renderer refuses to run under this query anyway; this only keeps the
  // waiting from happening in front of somebody who will see none of it.
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    startAsciiLoadClock();
    document.documentElement.classList.remove(PREPAINT_CLASS);
    return;
  }

  const elements = revealableTextElements();
  const outlines = [...document.querySelectorAll(OUTLINE_SELECTOR)];
  const images = [...document.querySelectorAll("main img")];
  if (!elements.length && !images.length) {
    // Nothing here to cover, but the hero is still waiting on this clock.
    startAsciiLoadClock();
    document.documentElement.classList.remove(PREPAINT_CLASS);
    return;
  }
  const instances = [];
  try {
    await whenPageIsReady();
    // One rendering opportunity for the layout the fonts just changed. Raced,
    // because a tab in the background never gets one and the covers can be
    // built there perfectly well: measuring and drawing to a canvas do not
    // need a frame, only running does.
    await Promise.race([afterTwoFrames(), afterDelay(SETTLE_TIMEOUT)]);

    elements.forEach((element, index) => {
      const options = element.matches(OWN_GROUND_SELECTOR)
        ? { background: getComputedStyle(element).backgroundColor }
        : undefined;
      instances.push(new AsciiTextReveal(element, index, options));
    });
    outlines.forEach((element, index) => {
      instances.push(new AsciiOutlineReveal(element, index));
    });
    const imageLayer = document.createElement("div");
    imageLayer.className = "ascii-image-reveal";
    imageLayer.setAttribute("aria-hidden", "true");
    document.body.append(imageLayer);
    images.forEach((element, index) => {
      instances.push(new AsciiImageReveal(element, index, imageLayer));
    });

    // Every cover is measured and painted at its first frame before the class
    // goes, so the browser's first visible page frame contains ASCII covers,
    // never the uncovered semantic DOM that was parsed underneath.
    const ready = instances.filter((instance) => instance.prepare());
    // Covers cache their palette. Reveal the real content if the reader
    // changes theme while it is still forming, including offscreen covers.
    window.addEventListener("themechange", () => {
      ready.forEach((instance) => instance.finish("theme-change"));
    }, { once: true });
    document.documentElement.classList.remove(PREPAINT_CLASS);
    document.documentElement.dataset.asciiLoad = "covered";

    await whenDrawable();
    // From here the page has one origin, and it is this line. Nothing before
    // it was animation; everything after it is.
    startAsciiLoadClock();
    ready.forEach((instance) => instance.begin());
    document.documentElement.dataset.asciiLoad = "running";
  } catch (error) {
    instances.forEach((instance) => instance.finish?.("error"));
    elements.forEach((element) => {
      element.dataset.asciiRevealState = "error";
      element.querySelector(".ascii-text-reveal__canvas")?.remove();
    });
    outlines.forEach((element) => {
      element.dataset.asciiOutlineState = "error";
      element.classList.remove("ascii-outline-reveal");
      element.querySelector(".ascii-outline-reveal__canvas")?.remove();
    });
    startAsciiLoadClock();
    document.documentElement.classList.remove(PREPAINT_CLASS);
    document.documentElement.dataset.asciiLoad = "error";
    console.warn("ASCII text reveal could not start", error);
  }
}

initialize();
