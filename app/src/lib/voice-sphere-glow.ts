/**
 * The light of the voice sphere: the scene is drawn into a multisampled,
 * high-range image, its glow is spread by a pyramid of small images, and one
 * last pass brings both to the screen.
 *
 * Written for it rather than taken from three's UnrealBloomPass for three
 * reasons. The glow is computed at a fixed size, so it is as wide on a dense
 * phone screen as on a desktop one, and costs the same few thousand pixels.
 * The highlights are rolled off instead of clipped, which used to burn the
 * talking sphere into a white disc. And the result carries a real coverage, so
 * the glow tints a light background instead of vanishing into it.
 */
import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

import type { Quality } from './voice-sphere-quality';

const LEVELS = 5;

const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Halves an image with 13 overlapping taps: a plain 4-tap average makes a
 *  thin comet flicker as it crosses the pixel grid. The first level also keeps
 *  only what is bright enough to glow. */
const DOWN_FRAG = /* glsl */ `
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uThreshold;
varying vec2 vUv;
vec3 tap(float x, float y) { return texture2D(uSource, vUv + uTexel * vec2(x, y)).rgb; }
void main() {
  vec3 c = tap(0.0, 0.0) * 0.125;
  c += (tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0)) * 0.125;
  c += (tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, -2.0) + tap(0.0, 2.0)) * 0.0625;
  c += (tap(-2.0, -2.0) + tap(2.0, -2.0) + tap(-2.0, 2.0) + tap(2.0, 2.0)) * 0.03125;
  float peak = max(c.r, max(c.g, c.b));
  c *= smoothstep(0.0, 1.0, (peak - uThreshold * 0.5) / max(uThreshold, 0.0001) + step(uThreshold, 0.0));
  gl_FragColor = vec4(min(c, vec3(24.0)), 1.0);
}
`;

const UP_FRAG = /* glsl */ `
uniform sampler2D uSource;
uniform vec2 uTexel;
uniform float uGain;
varying vec2 vUv;
vec3 tap(float x, float y) { return texture2D(uSource, vUv + uTexel * vec2(x, y)).rgb; }
void main() {
  vec3 c = tap(0.0, 0.0) * 4.0;
  c += (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0;
  c += tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
  gl_FragColor = vec4(c / 16.0 * uGain, 1.0);
}
`;

const FINAL_FRAG = /* glsl */ `
uniform sampler2D uScene;
uniform sampler2D uGlow;
uniform vec3 uTint;
uniform float uStrength;
uniform float uPlainHalo;
uniform float uPaper;
uniform vec2 uAspect;
varying vec2 vUv;

// Interleaved gradient noise: breaks the bands an 8-bit screen shows in a
// slow falloff, most of all on a dark OLED.
float grain(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

void main() {
  vec4 scene = texture2D(uScene, vUv);
  vec3 c = scene.rgb;
  if (uPlainHalo > 0.5) {
    float r = length((vUv - 0.5) * 2.0 * uAspect);
    c += uTint * uStrength * 0.55 * exp(-pow(max(r - 0.2, 0.0) / 0.3, 1.5));
  } else {
    // Around the body more than over it, or the relief drowns in its own light.
    c += texture2D(uGlow, vUv).rgb * uStrength * (1.0 - 0.7 * scene.a) * (1.0 - 0.45 * uPaper);
  }

  // Shoulder on the strongest channel: the hue holds, and only what is far
  // beyond white is let through toward it.
  float peak = max(c.r, max(c.g, c.b));
  float held = peak < 0.55 ? peak : 0.55 + 0.45 * (1.0 - exp(-(peak - 0.55) / 0.75));
  c *= held / max(peak, 0.0001);
  // On a light background white is a hole, not a light: colour stays there.
  c = mix(c, vec3(held), 0.35 * (1.0 - uPaper) * smoothstep(0.9, 5.0, peak));

  c = mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  c = clamp(c + (grain(gl_FragCoord.xy) - 0.5) / 255.0, 0.0, 1.0);
  // Premultiplied output: light covers as much as it shines. The body is
  // opaque on its own.
  float a = max(scene.a, max(c.r, max(c.g, c.b)));
  gl_FragColor = vec4(c, a);
}
`;

export type GlowFrame = {
  tint: THREE.Color;
  strength: number;
  /** The page behind is light. */
  paper: boolean;
};

export class SphereGlow {
  /** The scene is drawn here. */
  readonly target: THREE.WebGLRenderTarget;
  private readonly levels: THREE.WebGLRenderTarget[];
  private readonly down: THREE.ShaderMaterial;
  private readonly up: THREE.ShaderMaterial;
  private readonly final: THREE.ShaderMaterial;
  private readonly quad = new FullScreenQuad();
  private glowSize = 0;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    const { extensions } = renderer;
    // Without a drawable high-range format, 8 bits still glow, only flatter.
    const type = extensions.has('EXT_color_buffer_float') || extensions.has('EXT_color_buffer_half_float')
      ? THREE.HalfFloatType
      : THREE.UnsignedByteType;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type });
    this.levels = Array.from({ length: LEVELS }, () => new THREE.WebGLRenderTarget(1, 1, { type, depthBuffer: false }));
    const pass = { vertexShader: QUAD_VERT, depthTest: false, depthWrite: false };
    this.down = new THREE.ShaderMaterial({
      ...pass,
      fragmentShader: DOWN_FRAG,
      blending: THREE.NoBlending,
      uniforms: { uSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uThreshold: { value: 0 } },
    });
    this.up = new THREE.ShaderMaterial({
      ...pass,
      fragmentShader: UP_FRAG,
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      uniforms: { uSource: { value: null }, uTexel: { value: new THREE.Vector2() }, uGain: { value: 1 } },
    });
    this.final = new THREE.ShaderMaterial({
      ...pass,
      fragmentShader: FINAL_FRAG,
      blending: THREE.NoBlending,
      uniforms: {
        uScene: { value: this.target.texture },
        uGlow: { value: this.levels[0]!.texture },
        uTint: { value: new THREE.Color() },
        uStrength: { value: 0 },
        uPlainHalo: { value: 0 },
        uPaper: { value: 0 },
        uAspect: { value: new THREE.Vector2(1, 1) },
      },
    });
  }

  /** `width` and `height` in CSS pixels. */
  resize(width: number, height: number, quality: Quality): void {
    if (this.target.samples !== quality.samples) {
      this.target.dispose();
      this.target.samples = quality.samples;
    }
    this.target.setSize(Math.round(width * quality.pixelRatio), Math.round(height * quality.pixelRatio));
    const short = Math.min(width, height);
    this.final.uniforms.uAspect!.value.set(width / short, height / short);
    this.final.uniforms.uPlainHalo!.value = quality.glowSize > 0 ? 0 : 1;
    this.glowSize = quality.glowSize;
    if (this.glowSize === 0) return;
    this.levels.forEach((level, i) => {
      const scale = this.glowSize / short / 2 ** (i + 1);
      level.setSize(Math.max(2, Math.round(width * scale)), Math.max(2, Math.round(height * scale)));
    });
  }

  /** Spreads the glow of `target` and shows the result. */
  present(frame: GlowFrame): void {
    const { renderer, quad } = this;
    const autoClear = renderer.autoClear;
    // Each pass covers its whole image, or adds to it.
    renderer.autoClear = false;
    if (this.glowSize > 0) {
      const down = this.down.uniforms;
      quad.material = this.down;
      let source = this.target;
      this.levels.forEach((level, i) => {
        down.uSource!.value = source.texture;
        // Half a destination pixel, whatever the density of the source.
        down.uTexel!.value.set(0.5 / level.width, 0.5 / level.height);
        down.uThreshold!.value = i === 0 ? 0.16 : 0;
        renderer.setRenderTarget(level);
        quad.render(renderer);
        source = level;
      });
      const up = this.up.uniforms;
      quad.material = this.up;
      for (let i = LEVELS - 1; i > 0; i -= 1) {
        const from = this.levels[i]!;
        up.uSource!.value = from.texture;
        up.uTexel!.value.set(1 / from.width, 1 / from.height);
        up.uGain!.value = 0.85;
        renderer.setRenderTarget(this.levels[i - 1]!);
        quad.render(renderer);
      }
    }
    const final = this.final.uniforms;
    final.uTint!.value.copy(frame.tint);
    final.uStrength!.value = frame.strength;
    final.uPaper!.value = frame.paper ? 1 : 0;
    quad.material = this.final;
    renderer.setRenderTarget(null);
    quad.render(renderer);
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.target.dispose();
    for (const level of this.levels) level.dispose();
    this.down.dispose();
    this.up.dispose();
    this.final.dispose();
    this.quad.dispose();
  }
}
