/**
 * The voice sphere itself: a star, comets in orbit and fine dust.
 *
 * No mesh for the star, no multisampling, no image to blur: its body, its
 * edge and the light around it are worked out for each pixel by one shader
 * (`voice-sphere-star.ts`), straight onto the canvas. An edge that is computed
 * is smooth at any density, and a phone moves no intermediate image around.
 *
 * Imported by the sphere component only, itself loaded in the browser alone:
 * three.js touches `window` on import.
 */
import * as THREE from 'three';

import { GLSL_SHINE } from './voice-sphere-glsl';
import { ease, type Motion } from './voice-sphere-motion';
import type { VoiceSpherePalette } from './voice-sphere-palette';
import { STAR } from './voice-sphere-star';

const STAR_VERT = /* glsl */ `
uniform vec2 uAspect;
varying vec2 vAt;
void main() {
  vAt = position.xy * uAspect;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** What crosses the star is lost in its light, in front as well as behind,
 *  with the same smooth edge as its own. Drawn over it, a comet would be a
 *  stain. */
const GLSL_SIGHT = /* glsl */ `
uniform vec2 uCanvas; // physical pixels
uniform vec2 uAspect;
uniform float uRadius;
uniform float uPixel;
float inSight() {
  float r = length((gl_FragCoord.xy / uCanvas * 2.0 - 1.0) * uAspect);
  float seen = smoothstep(uRadius, uRadius * 1.25 + uPixel, r);
  // Nothing reaches the edge of the box, which would show as a cut.
  return seen * (1.0 - smoothstep(0.78, 1.0, r));
}
`;

/** Where a comet is, shared by its head and its trail. */
const GLSL_ORBIT = /* glsl */ `
uniform float uOrbit;
uniform float uSpread;
attribute vec3 aAxisU;
attribute vec3 aAxisV;
attribute vec4 aPath; // radius, start angle, signed speed, arc of the trail
vec3 onOrbit(float back) {
  float angle = aPath.y + uOrbit * aPath.z - sign(aPath.z) * back * aPath.w;
  return (aAxisU * cos(angle) + aAxisV * sin(angle)) * aPath.x * uSpread;
}
// Nearer is brighter: the depth of the orbits is read from the light.
float depthLight(vec3 p) { return 0.72 + 0.28 * clamp(p.z / 2.0, -1.0, 1.0); }
`;

/** The trail is a ribbon facing the screen, tapered to nothing. A GPU line is
 *  always one physical pixel wide: a hair on a phone, jagged on a desktop. */
const TRAIL_VERT = /* glsl */ `
${GLSL_ORBIT}
uniform vec2 uViewport; // CSS pixels
attribute vec2 aRibbon; // position along the trail, side
varying float vAlong;
varying float vAcross;
varying float vWidth;
varying float vNear;
void main() {
  vAlong = aRibbon.x;
  vec3 at = onOrbit(aRibbon.x);
  vNear = depthLight(at);
  vec4 here = projectionMatrix * modelViewMatrix * vec4(at, 1.0);
  vec4 ahead = projectionMatrix * modelViewMatrix * vec4(onOrbit(aRibbon.x - 0.02), 1.0);
  vec2 along = (ahead.xy / ahead.w - here.xy / here.w) * uViewport;
  vec2 across = normalize(vec2(-along.y, along.x) + 0.00001);
  float unit = min(uViewport.x, uViewport.y) / 224.0;
  vWidth = mix(${STAR.comets.width.toFixed(2)}, 0.12, sqrt(aRibbon.x)) * unit;
  // Room for a soft edge around the thinnest part.
  float room = vWidth * 1.6 + 1.4;
  vAcross = aRibbon.y * room;
  here.xy += across * vAcross * 2.0 / uViewport * here.w;
  gl_Position = here;
}
`;

const TRAIL_FRAG = /* glsl */ `
${GLSL_SHINE}
${GLSL_SIGHT}
uniform float uLevel;
varying float vAlong;
varying float vAcross;
varying float vWidth;
varying float vNear;
void main() {
  // Never thinner than the screen can show: under that it is drawn wider and
  // dimmer, so it fades instead of breaking up.
  float width = max(vWidth, 0.55);
  float line = exp(-vAcross * vAcross / (width * width)) * min(1.0, vWidth / 0.55);
  // Starts under the glow of the head, which hides the cut of the ribbon.
  float fade = pow(clamp(1.0 - vAlong, 0.0, 1.0), 1.8) * smoothstep(0.0, 0.045, vAlong);
  gl_FragColor = shine(line * fade * vNear * (0.95 + uLevel * 0.5) * ${STAR.comets.light.toFixed(2)}, 0.0) * inSight();
}
`;

const HEAD_VERT = /* glsl */ `
${GLSL_ORBIT}
uniform float uPoint; // physical pixels per unit at distance 1
varying float vNear;
void main() {
  vec3 at = onOrbit(0.0);
  vNear = depthLight(at);
  vec4 mv = modelViewMatrix * vec4(at, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = 0.3 * uPoint / -mv.z;
}
`;

const HEAD_FRAG = /* glsl */ `
${GLSL_SHINE}
${GLSL_SIGHT}
uniform float uLevel;
varying float vNear;
void main() {
  float r = min(length(gl_PointCoord - 0.5) * 2.0, 1.0);
  // On a light page a white point would be a hole: there it is colour only.
  float heat = exp(-r * r * 60.0) * mix(2.4, 1.1, uPaper) + 0.3 * pow(1.0 - r, 3.0);
  gl_FragColor = shine(heat * vNear * (1.0 + uLevel * 0.3) * ${STAR.comets.light.toFixed(2)}, 0.0) * inSight();
}
`;

const DUST_VERT = /* glsl */ `
uniform float uPoint;
uniform float uTwinkle;
uniform float uAir;
uniform float uSwell;
attribute vec3 aGrain; // brightness, size, phase
varying float vLight;
void main() {
  vec4 mv = modelViewMatrix * vec4(position * (1.0 + uSwell * 0.05), 1.0);
  gl_Position = projectionMatrix * mv;
  float size = aGrain.y * uPoint / -mv.z;
  // Under three pixels a point blinks as it crosses the grid: it is drawn at
  // three, dimmer.
  gl_PointSize = max(size, 3.0);
  float seen = min(1.0, size * size / 9.0);
  float twinkle = 0.88 + 0.12 * sin(uTwinkle * (0.4 + aGrain.z) + aGrain.z * 40.0);
  vLight = aGrain.x * seen * twinkle * (1.0 + uAir * 0.8 + uSwell * 0.35);
}
`;

const DUST_FRAG = /* glsl */ `
${GLSL_SHINE}
${GLSL_SIGHT}
varying float vLight;
void main() {
  float r = min(length(gl_PointCoord - 0.5) * 2.0, 1.0);
  float soft = 1.0 - r * r;
  gl_FragColor = shine(vLight * soft * soft * mix(1.0, 0.5, uPaper), 0.0) * inSight();
}
`;

/** Distance from the centre that must stay in the shorter side of the box: in
 *  a small, possibly wide strip the sphere stays whole, never cropped. */
const FRAME_RADIUS = 3.1;
const FOV = 45;
const TRAIL_STEPS = 48;
const PALETTE_TAU_MS = 280;

/** Already multiplied by its coverage, laid over what is there. */
const LAID_OVER = {
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
} as const;

function cometGeometries(): { trails: THREE.BufferGeometry; heads: THREE.BufferGeometry } {
  const { count, near, far } = STAR.comets;
  const trail = { u: [] as number[], v: [] as number[], path: [] as number[], ribbon: [] as number[], index: [] as number[] };
  const head = { u: [] as number[], v: [] as number[], path: [] as number[] };
  const turn = new THREE.Euler();
  const u = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let c = 0; c < count; c += 1) {
    turn.set((Math.random() - 0.5) * 1.7, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 1.7);
    u.set(1, 0, 0).applyEuler(turn);
    v.set(0, 0, 1).applyEuler(turn);
    const path = [
      near + ((c + Math.random()) / count) * (far - near),
      // Spread around the star: pure chance bunches them on one side.
      ((c + Math.random() * 0.7) / count) * Math.PI * 2 * 1.618,
      (0.4 + Math.random() * 0.45) * (c % 2 ? 1 : -1),
      0.9 + Math.random() * 0.9,
    ];
    head.u.push(...u.toArray());
    head.v.push(...v.toArray());
    head.path.push(...path);
    const first = c * (TRAIL_STEPS + 1) * 2;
    for (let i = 0; i <= TRAIL_STEPS; i += 1) {
      for (const side of [-1, 1]) {
        trail.u.push(...u.toArray());
        trail.v.push(...v.toArray());
        trail.path.push(...path);
        trail.ribbon.push(i / TRAIL_STEPS, side);
      }
      if (i < TRAIL_STEPS) {
        const at = first + i * 2;
        trail.index.push(at, at + 1, at + 2, at + 1, at + 3, at + 2);
      }
    }
  }
  const build = (data: { u: number[]; v: number[]; path: number[] }) => {
    const geometry = new THREE.BufferGeometry();
    // Never read by the shaders; three counts the vertices from it.
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.u, 3));
    geometry.setAttribute('aAxisU', new THREE.Float32BufferAttribute(data.u, 3));
    geometry.setAttribute('aAxisV', new THREE.Float32BufferAttribute(data.v, 3));
    geometry.setAttribute('aPath', new THREE.Float32BufferAttribute(data.path, 4));
    return geometry;
  };
  const trails = build(trail);
  trails.setAttribute('aRibbon', new THREE.Float32BufferAttribute(trail.ribbon, 2));
  trails.setIndex(trail.index);
  return { trails, heads: build(head) };
}

function dustGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const grains: number[] = [];
  for (let i = 0; i < STAR.dust; i += 1) {
    const radius = 1.5 + Math.random() ** 0.8 * 2.6;
    const y = Math.random() * 2 - 1;
    const angle = Math.random() * Math.PI * 2;
    const flat = Math.sqrt(1 - y * y);
    positions.push(Math.cos(angle) * flat * radius, y * radius * 0.85, Math.sin(angle) * flat * radius);
    // Mostly faint, a few bright: a sky, not a texture.
    const bright = Math.random() ** 5;
    grains.push(0.35 + bright * 1.6, 0.028 + bright * 0.04, Math.random());
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aGrain', new THREE.Float32BufferAttribute(grains, 3));
  return geometry;
}

/** One triangle larger than the screen. */
function screenGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  return geometry;
}

export type SphereScene = {
  canvas: HTMLCanvasElement;
  /** Size of the box in CSS pixels, and how finely to draw it. Takes
   *  effect with the next `draw`: a resized canvas is blank until then. */
  resize(width: number, height: number, pixelRatio: number): void;
  /** Starts compiling the shaders, which the browser does in the background:
   *  a first `draw` a little later does not freeze the page. */
  prepare(): void;
  draw(motion: Motion, palette: VoiceSpherePalette, elapsedMs: number): void;
  /** Whether the page behind is light: the same light is mixed differently. */
  setPaper(light: boolean): void;
  /** Whether the colours have reached the palette last drawn. */
  settled(): boolean;
  dispose(): void;
};

/** Throws when the browser gives no WebGL context. */
export function createSphereScene(palette: VoiceSpherePalette): SphereScene {
  // Every edge is softened by its own shader: the canvas needs no
  // multisampling, and with nothing solid in the scene, no depth either.
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, depth: false });
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;width:100%;height:100%';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);

  // One set of uniforms for every material: a value is written once.
  const uniforms = {
    uFlow: { value: 0 },
    uDrift: { value: 0 },
    uOrbit: { value: 0 },
    uTwinkle: { value: 0 },
    uSpread: { value: 1 },
    uTwist: { value: 0 },
    uPush: { value: 0 },
    uShine: { value: 0 },
    uRadius: { value: STAR.radius },
    uLevel: { value: 0 },
    uSwell: { value: 0 },
    uAir: { value: 0 },
    uPoint: { value: 1 },
    /** One physical pixel, in halves of the shorter side. */
    uPixel: { value: 0.01 },
    uAspect: { value: new THREE.Vector2(1, 1) },
    uCanvas: { value: new THREE.Vector2(1, 1) },
    uViewport: { value: new THREE.Vector2(1, 1) },
    uPaper: { value: 0 },
    uDeep: { value: new THREE.Color(palette.a) },
    uTone: { value: new THREE.Color(palette.b) },
    uGlow: { value: new THREE.Color(palette.glow) },
    uHot: { value: new THREE.Color(palette.hot) },
  };

  const comets = cometGeometries();
  const dust = dustGeometry();
  const screen = screenGeometry();
  const materials: THREE.ShaderMaterial[] = [];
  const material = (vertexShader: string, fragmentShader: string, side: THREE.Side = THREE.FrontSide) => {
    const made = new THREE.ShaderMaterial({ vertexShader, fragmentShader, side, ...LAID_OVER });
    // Assigned after the constructor, which would copy the shared values.
    made.uniforms = uniforms;
    materials.push(made);
    return made;
  };

  const star = new THREE.Mesh(screen, material(STAR_VERT, STAR.fragment));
  const stars = new THREE.Points(dust, material(DUST_VERT, DUST_FRAG));
  const trails = new THREE.Mesh(comets.trails, material(TRAIL_VERT, TRAIL_FRAG, THREE.DoubleSide));
  const heads = new THREE.Points(comets.heads, material(HEAD_VERT, HEAD_FRAG));
  [star, stars, trails, heads].forEach((object, i) => {
    // The shaders place the vertices: three's bounds would be wrong.
    object.frustumCulled = false;
    object.renderOrder = i;
    scene.add(object);
  });

  let pending: { width: number; height: number; pixelRatio: number } | null = null;
  const applySize = () => {
    if (!pending) return;
    const { width, height, pixelRatio } = pending;
    pending = null;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height, false);
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const short = Math.min(width, height);
    camera.aspect = width / height;
    camera.position.z = FRAME_RADIUS / (tan * Math.min(1, camera.aspect));
    camera.updateProjectionMatrix();
    uniforms.uPoint.value = (height * pixelRatio) / (2 * tan);
    uniforms.uPixel.value = 2 / (short * pixelRatio);
    uniforms.uAspect.value.set(width / short, height / short);
    uniforms.uCanvas.value.set(canvas.width, canvas.height);
    uniforms.uViewport.value.set(width, height);
  };

  const scratch = new THREE.Color();
  let unsettled = 0;
  const approach = (color: THREE.Color, target: string, elapsedMs: number) => {
    scratch.set(target);
    color.setRGB(
      ease(color.r, scratch.r, elapsedMs, PALETTE_TAU_MS),
      ease(color.g, scratch.g, elapsedMs, PALETTE_TAU_MS),
      ease(color.b, scratch.b, elapsedMs, PALETTE_TAU_MS),
    );
    unsettled = Math.max(unsettled, Math.abs(color.r - scratch.r), Math.abs(color.g - scratch.g), Math.abs(color.b - scratch.b));
  };

  return {
    canvas,
    resize(width, height, pixelRatio) {
      pending = { width, height, pixelRatio };
    },
    prepare() {
      applySize();
      renderer.compile(scene, camera);
    },
    draw(motion, target, elapsedMs) {
      applySize();
      unsettled = 0;
      approach(uniforms.uDeep.value, target.a, elapsedMs);
      approach(uniforms.uTone.value, target.b, elapsedMs);
      approach(uniforms.uGlow.value, target.glow, elapsedMs);
      approach(uniforms.uHot.value, target.hot, elapsedMs);
      uniforms.uFlow.value = motion.flow;
      uniforms.uDrift.value = motion.drift;
      uniforms.uOrbit.value = motion.orbit;
      uniforms.uSpread.value = motion.orbits;
      uniforms.uTwist.value = motion.twist;
      uniforms.uPush.value = motion.push;
      uniforms.uShine.value = motion.shine + motion.shineGain * motion.level;
      uniforms.uLevel.value = motion.level;
      uniforms.uSwell.value = motion.swell;
      uniforms.uAir.value = motion.air;
      // Follows the travelled distance, so reduced motion holds it still too.
      uniforms.uTwinkle.value = motion.orbit * 3;
      const breath = Math.sin(motion.flow * 2.1) * 0.012;
      uniforms.uRadius.value = STAR.radius * motion.body * (1 + breath + motion.swell * STAR.swell);
      stars.rotation.set(0.12, motion.orbit * 0.05, 0);
      renderer.render(scene, camera);
    },
    setPaper(light) {
      uniforms.uPaper.value = light ? 1 : 0;
    },
    settled: () => unsettled < 0.004,
    dispose() {
      comets.trails.dispose();
      comets.heads.dispose();
      dust.dispose();
      screen.dispose();
      for (const made of materials) made.dispose();
      renderer.dispose();
      // Browsers cap the number of live contexts: waiting for the garbage
      // collector would leave one behind at every call.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
