import { GLSL_SHINE, GLSL_SNOISE } from './voice-sphere-glsl';

/** The star the sphere is made of: its shader, and what goes around it. */
type Star = {
  /** At rest, in halves of the shorter side of the box. */
  radius: number;
  /** What the voice adds to the radius, as a share of it. */
  swell: number;
  fragment: string;
  comets: {
    count: number;
    /** Range of the orbits, in the units of the camera (3.1 is the edge). */
    near: number;
    far: number;
    /** Thickness of a trail at its head, in CSS pixels. */
    width: number;
    light: number;
  };
  dust: number;
};

const UNIFORMS = /* glsl */ `
uniform float uRadius;
uniform float uPixel;
uniform float uFlow;
uniform float uDrift;
uniform float uTwist;
uniform float uPush;
uniform float uShine;
uniform float uLevel;
uniform float uSwell;
uniform float uAir;
varying vec2 vAt;
${GLSL_SNOISE}
${GLSL_SHINE}
vec2 turned(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
`;

/**
 * A sun: a white-hot heart, a warm limb, a crown of fine plumes, and thin
 * arches of fire that rise from the limb with the voice.
 */
const FRAGMENT = /* glsl */ `
${UNIFORMS}
// An arch standing on the limb. Each lives its own life, then rises elsewhere.
float arch(vec2 p, float seed) {
  float life = uFlow * 0.22 + seed * 0.618;
  float turn = floor(life);
  float age = fract(life);
  float angle = 6.2832 * fract(seed * 0.381966 + turn * 0.7548) + (age - 0.5) * 0.25;
  float rise = sin(age * 3.1416);
  float tall = rise * (0.03 + 0.17 * uSwell * (0.6 + 0.4 * sin(seed * 9.0)));
  vec2 foot = vec2(cos(angle), sin(angle));
  // Feet a little under the surface, and the whole leaning.
  vec2 q = vec2(dot(p, foot) - uRadius + 0.012, dot(p, vec2(-foot.y, foot.x)));
  q.y += q.x * 0.5 * sin(seed * 5.0);
  float wide = tall * 0.85 + 0.015;
  float around = length(q / vec2(tall + 0.001, wide));
  float off = abs(around - 1.0) * min(tall, wide);
  // Two jets that meet: bright at the feet, one more than the other, almost
  // gone at the top. An even line would be a wire.
  float up = clamp(q.x / (tall + 0.001), 0.0, 1.0);
  float jet = mix(1.0, 0.3, up * up) * (0.65 + 0.35 * clamp(q.y / wide, -1.0, 1.0) * sin(seed * 7.0));
  float thick = max(0.006 + 0.006 * (1.0 - up), uPixel * 0.9);
  float line = exp(-off * off / (thick * thick)) + 0.22 * exp(-off / 0.025);
  return line * jet * rise * (0.25 + 0.75 * uSwell);
}
void main() {
  float r = length(vAt);
  if (r > 1.0) { gl_FragColor = vec4(0.0); return; }
  vec2 dir = vAt / max(r, 0.0001);
  float d = r - uRadius;
  float out_ = max(d, 0.0);

  // The crown starts at the limb with the very heat of the surface: with no
  // step between the two, there is no outline.
  vec2 wound = turned(dir, uTwist * out_ * 5.0);
  float broad = snoise(vec3(wound * 1.9, out_ * 1.6 - uDrift * 0.8));
  float plume = snoise(vec3(wound * 5.0, out_ * 1.8 - uDrift * 1.3 + 7.0));
  float hair = d > 0.0 ? snoise(vec3(wound * 15.0, out_ * 2.2 - uDrift * 1.8 + 13.0)) : 0.0;
  float gather = clamp(0.5 + 0.32 * broad + 0.3 * plume, 0.0, 1.0);
  float reach = (0.04 + 0.22 * gather * gather) * (0.75 + 0.5 * uShine);
  float heat = exp(-out_ / reach) * (0.42 + 0.36 * uShine) * (0.82 + 0.34 * hair * smoothstep(0.0, 0.1, out_));
  heat += exp(-out_ / 0.035) * 0.34 + exp(-out_ / 0.21) * (0.13 + 0.32 * uShine);

  // However loud, the limb stays warm: white is for the heart.
  heat /= 1.0 + heat * 0.28;

  if (d < 0.0) {
    // Limb darkening, as on a real star: white heart, golden face, warm edge.
    float face = 1.0 - (r * r) / (uRadius * uRadius);
    vec3 q = vec3(vAt / uRadius, sqrt(face));
    q.xz = turned(q.xz, uFlow * 0.18);
    // Convection, light upon light: it never darkens the surface.
    float boil = 0.5 + 0.5 * snoise(q * 3.0 + vec3(0.0, uFlow * 0.25, 0.0));
    heat += face * (1.45 + 0.35 * boil * (1.0 - face) + 0.4 * uLevel);
  } else {
    float fire = 0.0;
    for (int i = 0; i < 5; i++) fire += arch(vAt, float(i) + 1.0);
    heat += min(fire * 1.5, 1.4) * (1.0 - 0.4 * min(heat, 1.0));
  }
  heat *= (1.0 - 0.1 * uTwist) * (1.0 - smoothstep(0.62, 0.98, r));
  float body = 1.0 - smoothstep(-0.03, 0.05, d);
  vec4 color = shine(heat, body);
  color.rgb = clamp(color.rgb + grain(gl_FragCoord.xy) / 255.0 * step(0.002, color.a), 0.0, 1.0);
  gl_FragColor = color;
}
`;

export const STAR: Star = {
  radius: 0.335,
  swell: 0.1,
  fragment: FRAGMENT,
  comets: { count: 6, near: 1.55, far: 2.5, width: 1.7, light: 1 },
  dust: 520,
};
