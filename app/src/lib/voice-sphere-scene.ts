/**
 * The voice sphere itself: a living core, a glassy shell, comets in orbit and
 * star dust. Everything that moves is computed on the GPU from a handful of
 * numbers, so a frame costs the page's thread almost nothing.
 *
 * Imported by the sphere component only, itself loaded in the browser alone:
 * three.js touches `window` on import.
 */
import * as THREE from 'three';

import { ease, type Motion } from './voice-sphere-motion';
import type { VoiceSpherePalette } from './voice-sphere-palette';
import { SphereGlow } from './voice-sphere-glow';
import type { Quality } from './voice-sphere-quality';

/** 3D simplex (Ashima/IQ, public domain): organic noise computed on the GPU,
 *  to deform the sphere without a CPU loop over the vertices every frame. */
const GLSL_SNOISE = /* glsl */ `
vec3 mod289(vec3 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 mod289(vec4 x) { return x - floor(x * (1.0 / 289.0)) * 289.0; }
vec4 permute(vec4 x) { return mod289(((x * 34.0) + 10.0) * x); }
vec4 taylorInvSqrt(vec4 r) { return 1.79284291400159 - 0.85373472095314 * r; }
float snoise(vec3 v) {
  const vec2 C = vec2(1.0 / 6.0, 1.0 / 3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
    i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0, p0), dot(p1, p1), dot(p2, p2), dot(p3, p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0, x0), dot(x1, x1), dot(x2, x2), dot(x3, x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m * m, vec4(dot(p0, x0), dot(p1, x1), dot(p2, x2), dot(p3, x3)));
}
`;

const CORE_RADIUS = 1.12;

const CORE_VERT = /* glsl */ `
uniform float uFlow;
uniform float uRelief;
uniform float uGrain;
varying float vDisp;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vPoint;
${GLSL_SNOISE}
// The low octave gives the swell, the high one keeps the surface alive.
float field(vec3 p) {
  return snoise(p * uGrain + vec3(0.0, uFlow * 0.55, uFlow * 0.3))
    + 0.17 * snoise(p * uGrain * 2.1 - vec3(uFlow * 0.9, 0.0, uFlow * 0.4));
}
vec3 surface(vec3 n, float d) { return n * (${CORE_RADIUS.toFixed(2)} + d * uRelief); }
void main() {
  vec3 n = normalize(position);
  vDisp = field(n);
  vec3 p = surface(n, vDisp);
  // The real normal of the deformed surface, from two close neighbours: it is
  // what lets the edge light run along the folds.
  vec3 t = normalize(cross(n, abs(n.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
  vec3 b = cross(n, t);
  vec3 nt = normalize(n + t * 0.03);
  vec3 nb = normalize(n + b * 0.03);
  vec3 bent = normalize(cross(surface(nt, field(nt)) - p, surface(nb, field(nb)) - p));
  bent *= sign(dot(bent, n));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vNormal = normalize(normalMatrix * bent);
  vView = -mv.xyz;
  vPoint = n;
  gl_Position = projectionMatrix * mv;
}
`;

const CORE_FRAG = /* glsl */ `
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uGlow;
uniform float uLevel;
uniform float uAir;
uniform float uFlow;
uniform float uGrain;
uniform float uPaper;
varying float vDisp;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vPoint;
${GLSL_SNOISE}
void main() {
  vec3 n = normalize(vNormal);
  float facing = clamp(dot(n, normalize(vView)), 0.0, 1.0);
  float edge = pow(1.0 - facing, 2.4);
  float height = clamp(vDisp * 0.5 + 0.5, 0.0, 1.0);

  // Deep folds glow against a dark page and look dirty on a light one.
  vec3 col = mix(uColorA * mix(0.62, 0.78, uPaper), uColorB * mix(1.0, 1.15, uPaper), smoothstep(0.1, 0.9, height));
  // A soft light from above gives the folds their volume.
  col *= mix(0.8, 0.95, uPaper) + mix(0.34, 0.26, uPaper) * dot(n, normalize(vec3(-0.35, 0.8, 0.5)));

  // Filaments of light under the surface, which the voice sets ablaze.
  float ridge = 1.0 - abs(snoise(vPoint * (uGrain * 1.6 + 0.9) + vec3(uFlow * 0.5, -uFlow * 0.35, 3.7)));
  float filament = pow(ridge, 9.0);
  col += uGlow * filament * (0.1 + uLevel * 0.6 + uAir * 0.9);

  // The heart lights up, then the edge: the sphere seems lit from within.
  col += uGlow * uLevel * 0.12 * facing * facing;
  col += uGlow * edge * (0.7 + uLevel * 1.3);
  gl_FragColor = vec4(col, 1.0);
}
`;

const SHELL_VERT = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = -mv.xyz;
  gl_Position = projectionMatrix * mv;
}
`;

const SHELL_FRAG = /* glsl */ `
uniform vec3 uGlow;
uniform float uLevel;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float facing = min(abs(dot(normalize(vNormal), normalize(vView))), 1.0);
  // Brightest just inside the outline, and gone at it: glass, not a drawn circle.
  float rim = pow(1.0 - facing, 3.2) * smoothstep(0.0, 0.28, facing);
  gl_FragColor = vec4(uGlow * rim * (0.4 + uLevel * 0.75), 0.0);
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
`;

/** The trail is a ribbon facing the screen, tapered to nothing. A GPU line is
 *  always one physical pixel wide: a hair on a phone, jagged on a desktop. */
const TRAIL_VERT = /* glsl */ `
${GLSL_ORBIT}
uniform vec2 uViewport; // CSS pixels
attribute vec2 aRibbon; // position along the trail, side
varying float vAlong;
varying float vSide;
void main() {
  vAlong = aRibbon.x;
  vSide = aRibbon.y;
  vec4 here = projectionMatrix * modelViewMatrix * vec4(onOrbit(aRibbon.x), 1.0);
  vec4 ahead = projectionMatrix * modelViewMatrix * vec4(onOrbit(aRibbon.x - 0.02), 1.0);
  vec2 along = (ahead.xy / ahead.w - here.xy / here.w) * uViewport;
  vec2 across = normalize(vec2(-along.y, along.x) + 0.00001);
  float width = mix(2.6, 0.6, sqrt(aRibbon.x)) * (min(uViewport.x, uViewport.y) / 224.0);
  here.xy += across * aRibbon.y * width / uViewport * here.w;
  gl_Position = here;
}
`;

const TRAIL_FRAG = /* glsl */ `
uniform vec3 uGlow;
uniform float uLevel;
varying float vAlong;
varying float vSide;
void main() {
  // Clamped: at the edge of a triangle, multisampling reads these slightly
  // out of range, and a power of a negative number is not a number. One such
  // pixel is spread over the whole image by the glow.
  float fade = pow(clamp(1.0 - vAlong, 0.0, 1.0), 2.2) * max(1.0 - vSide * vSide, 0.0);
  gl_FragColor = vec4(uGlow * fade * (0.85 + uLevel * 0.9), 0.0);
}
`;

const HEAD_VERT = /* glsl */ `
${GLSL_ORBIT}
uniform float uPoint; // physical pixels per unit at distance 1
void main() {
  vec4 mv = modelViewMatrix * vec4(onOrbit(0.0), 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = 0.24 * uPoint / -mv.z;
}
`;

const HEAD_FRAG = /* glsl */ `
uniform vec3 uGlow;
uniform float uLevel;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  float light = exp(-r * r * 14.0) * 2.2 + 0.22 * pow(max(1.0 - r, 0.0), 2.0);
  gl_FragColor = vec4(uGlow * light * (1.0 + uLevel * 0.8), 0.0);
}
`;

const DUST_VERT = /* glsl */ `
uniform float uPoint;
uniform float uTwinkle;
uniform float uAir;
uniform float uLevel;
attribute vec3 aGrain; // brightness, size, phase
varying float vLight;
void main() {
  vec4 mv = modelViewMatrix * vec4(position * (1.0 + uLevel * 0.035), 1.0);
  gl_Position = projectionMatrix * mv;
  float size = aGrain.y * uPoint / -mv.z;
  // Under two pixels a point blinks as it moves: it is drawn at two, dimmer.
  gl_PointSize = max(size, 2.0);
  float seen = min(1.0, size * size / 4.0);
  float twinkle = 0.72 + 0.28 * sin(uTwinkle * (0.7 + aGrain.z * 1.6) + aGrain.z * 40.0);
  vLight = aGrain.x * seen * twinkle * (1.0 + (uAir * 2.6 + uLevel * 0.6) * step(0.45, aGrain.z));
}
`;

const DUST_FRAG = /* glsl */ `
uniform vec3 uGlow;
varying float vLight;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  gl_FragColor = vec4(uGlow * vLight * smoothstep(1.0, 0.1, r), 0.0);
}
`;

/** Distance from the centre that must stay in the shorter side of the box: in
 *  a small, possibly wide strip the sphere stays whole, never cropped. */
const FRAME_RADIUS = 3.1;
const FOV = 45;

const COMETS = 8;
const TRAIL_STEPS = 40;
const DUST = 900;

/** Light adds up and never covers: its alpha stays out of the image, which
 *  the last pass works out from the brightness. */
const LIGHT = {
  transparent: true,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.ZeroFactor,
  blendDstAlpha: THREE.OneFactor,
} as const;

const PALETTE_TAU_MS = 280;

function cometGeometries(): { trails: THREE.BufferGeometry; heads: THREE.BufferGeometry } {
  const trail = { u: [] as number[], v: [] as number[], path: [] as number[], ribbon: [] as number[], index: [] as number[] };
  const head = { u: [] as number[], v: [] as number[], path: [] as number[] };
  const turn = new THREE.Euler();
  const u = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let c = 0; c < COMETS; c += 1) {
    turn.set((Math.random() - 0.5) * 1.7, Math.random() * Math.PI * 2, (Math.random() - 0.5) * 1.7);
    u.set(1, 0, 0).applyEuler(turn);
    v.set(0, 0, 1).applyEuler(turn);
    const path = [
      1.75 + Math.random() * 0.75,
      // Spread around the sphere: pure chance bunches them on one side.
      ((c + Math.random() * 0.7) / COMETS) * Math.PI * 2,
      (0.55 + Math.random() * 0.6) * (c % 2 ? 1 : -1),
      1 + Math.random() * 0.7,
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
  for (let i = 0; i < DUST; i += 1) {
    const radius = 1.9 + Math.random() ** 0.8 * 2.4;
    const y = Math.random() * 2 - 1;
    const angle = Math.random() * Math.PI * 2;
    const flat = Math.sqrt(1 - y * y);
    positions.push(Math.cos(angle) * flat * radius, y * radius * 0.8, Math.sin(angle) * flat * radius);
    // Mostly faint, a few bright: a sky, not a texture.
    const bright = Math.random() ** 3;
    grains.push(0.25 + bright * 1.1, 0.03 + bright * 0.045, Math.random());
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aGrain', new THREE.Float32BufferAttribute(grains, 3));
  return geometry;
}

export type SphereScene = {
  canvas: HTMLCanvasElement;
  /** Size of the box in CSS pixels, and the quality to draw it at. Takes
   *  effect with the next `draw`: a resized canvas is blank until then. */
  resize(width: number, height: number, quality: Quality): void;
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
  // The outline is smoothed in the scene's own image: multisampling the
  // canvas, which only ever receives a flat picture, would be paid for nothing.
  const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: true, depth: false });
  renderer.setClearColor(0x000000, 0);
  const canvas = renderer.domElement;
  canvas.style.cssText = 'display:block;width:100%;height:100%';

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 100);
  const glow = new SphereGlow(renderer);

  // One set of uniforms for every material: a value is written once.
  const uniforms = {
    uFlow: { value: 0 },
    uOrbit: { value: 0 },
    uTwinkle: { value: 0 },
    uSpread: { value: 1 },
    uRelief: { value: 0 },
    uGrain: { value: 1 },
    uLevel: { value: 0 },
    uAir: { value: 0 },
    uPoint: { value: 1 },
    uViewport: { value: new THREE.Vector2(1, 1) },
    uPaper: { value: 0 },
    uColorA: { value: new THREE.Color(palette.a) },
    uColorB: { value: new THREE.Color(palette.b) },
    uGlow: { value: new THREE.Color(palette.glow) },
  };

  const coreGeometry = new THREE.SphereGeometry(1, 112, 80);
  const shellGeometry = new THREE.SphereGeometry(1.58, 64, 48);
  const comets = cometGeometries();
  const dust = dustGeometry();
  const material = (vertexShader: string, fragmentShader: string, extra: THREE.ShaderMaterialParameters) => {
    const made = new THREE.ShaderMaterial({ vertexShader, fragmentShader, ...extra });
    // Assigned after the constructor, which would copy the shared values.
    made.uniforms = uniforms;
    return made;
  };
  const coreMaterial = material(CORE_VERT, CORE_FRAG, {});
  const shellMaterial = material(SHELL_VERT, SHELL_FRAG, { ...LIGHT, side: THREE.BackSide });
  const trailMaterial = material(TRAIL_VERT, TRAIL_FRAG, { ...LIGHT, side: THREE.DoubleSide });
  const headMaterial = material(HEAD_VERT, HEAD_FRAG, LIGHT);
  const dustMaterial = material(DUST_VERT, DUST_FRAG, LIGHT);

  const core = new THREE.Mesh(coreGeometry, coreMaterial);
  const shell = new THREE.Mesh(shellGeometry, shellMaterial);
  const trails = new THREE.Mesh(comets.trails, trailMaterial);
  const heads = new THREE.Points(comets.heads, headMaterial);
  const stars = new THREE.Points(dust, dustMaterial);
  for (const object of [core, shell, trails, heads, stars]) {
    // The shaders move the vertices: three's bounds would be wrong.
    object.frustumCulled = false;
    scene.add(object);
  }

  let pending: { width: number; height: number; quality: Quality } | null = null;
  const applySize = () => {
    if (!pending) return;
    const { width, height, quality } = pending;
    pending = null;
    renderer.setPixelRatio(quality.pixelRatio);
    renderer.setSize(width, height, false);
    glow.resize(width, height, quality);
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    camera.aspect = width / height;
    camera.position.z = FRAME_RADIUS / (tan * Math.min(1, camera.aspect));
    camera.updateProjectionMatrix();
    uniforms.uPoint.value = (height * quality.pixelRatio) / (2 * tan);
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
    resize(width, height, quality) {
      pending = { width, height, quality };
    },
    prepare() {
      applySize();
      // The programs depend on where they draw to: compile for the image.
      renderer.setRenderTarget(glow.target);
      renderer.compile(scene, camera);
      renderer.setRenderTarget(null);
    },
    draw(motion, target, elapsedMs) {
      applySize();
      unsettled = 0;
      approach(uniforms.uColorA.value, target.a, elapsedMs);
      approach(uniforms.uColorB.value, target.b, elapsedMs);
      approach(uniforms.uGlow.value, target.glow, elapsedMs);
      uniforms.uFlow.value = motion.flow;
      uniforms.uOrbit.value = motion.orbit;
      uniforms.uSpread.value = motion.orbits;
      uniforms.uRelief.value = motion.relief + motion.reliefGain * motion.swell;
      uniforms.uGrain.value = motion.grain;
      uniforms.uLevel.value = motion.level;
      uniforms.uAir.value = motion.air;
      // Follows the travelled distance, so reduced motion holds it still too.
      uniforms.uTwinkle.value = motion.orbit * 3;

      const breath = Math.sin(motion.flow * 2.1) * 0.012;
      core.scale.setScalar(1 + breath + motion.swell * 0.13);
      core.rotation.y = motion.flow * 0.22;
      shell.scale.setScalar(1 + breath * 0.6 + motion.swell * 0.07);
      stars.rotation.y = motion.orbit * 0.06;

      renderer.setRenderTarget(glow.target);
      renderer.render(scene, camera);
      glow.present({ tint: uniforms.uGlow.value, strength: motion.glow + motion.glowGain * motion.level, paper: uniforms.uPaper.value > 0 });
    },
    setPaper(light) {
      uniforms.uPaper.value = light ? 1 : 0;
    },
    settled: () => unsettled < 0.004,
    dispose() {
      coreGeometry.dispose();
      shellGeometry.dispose();
      comets.trails.dispose();
      comets.heads.dispose();
      dust.dispose();
      coreMaterial.dispose();
      shellMaterial.dispose();
      trailMaterial.dispose();
      headMaterial.dispose();
      dustMaterial.dispose();
      glow.dispose();
      renderer.dispose();
      // Browsers cap the number of live contexts: waiting for the garbage
      // collector would leave one behind at every call.
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
