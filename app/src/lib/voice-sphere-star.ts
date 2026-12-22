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
 * A nova, heir of the first sphere: a broad incandescent body crowned with
 * tongues of flame, inside a thin shell of glass, and rings of light that the
 * voice sends out.
 */
const FRAGMENT = /* glsl */ `
${UNIFORMS}
void main() {
  float r = length(vAt);
  if (r > 1.0) { gl_FragColor = vec4(0.0); return; }
  vec2 dir = vAt / max(r, 0.0001);
  float d = r - uRadius;
  float shell = 0.52 + 0.035 * uSwell - 0.05 * uTwist;

  // Tongues of flame, two sizes of them. The fire has no outline: its heat
  // falls from the body to the tip of each tongue.
  float out_ = max(d, 0.0);
  vec2 wound = turned(dir, uTwist * out_ * 6.0);
  float big = 0.5 + 0.5 * snoise(vec3(wound * 2.6, uFlow * 0.3 - uDrift * 0.6 + r * 1.5));
  float small = 0.5 + 0.5 * snoise(vec3(wound * 5.0, uFlow * 0.45 - uDrift * 1.0 + r * 2.5 + 5.0));
  float tongue = 0.03 + (0.05 + 0.17 * uSwell) * (0.85 * big * big + 0.55 * small * small * (0.3 + big));
  float up = min(out_ / tongue, 1.0);
  float flame = pow(1.0 - up, 1.8);

  float face = max(0.0, 1.0 - (r * r) / (uRadius * uRadius));
  float heat = (0.7 + 0.2 * uLevel) * flame;
  heat *= 1.0 - 0.1 * uTwist;
  heat += (exp(-out_ / 0.07) * 0.22 + exp(-out_ / 0.2) * 0.26) * (0.4 + 0.75 * uShine);
  // However loud, the limb stays warm: white is for the heart.
  heat /= 1.0 + heat * 0.28;
  heat += face * (1.45 + 0.4 * uLevel) * (1.0 - 0.1 * uTwist);
  float body = 1.0 - smoothstep(-0.03, 0.05, d);

  // Glass: lit on one side, thin, gone on the other.
  float off = r - shell;
  float thick = max(0.0055, uPixel * 0.8);
  float side = 0.5 + 0.5 * dot(dir, normalize(vec2(-0.6, 0.8)));
  heat += (exp(-off * off / (thick * thick)) * (0.12 + 0.4 * side * side)
    + smoothstep(shell - 0.14, shell, r) * step(r, shell) * 0.09 * side) * (0.7 + 0.5 * uShine);

  // Rings travelling from the body to the edge, out with a voice, in to listen.
  float way = (r - uRadius) / 0.62;
  float run = fract(way * 1.5 - uDrift * 0.9);
  float ring = exp(-pow((run - 0.5) / 0.055, 2.0)) * smoothstep(0.0, 0.2, way) * smoothstep(1.0, 0.3, way);
  heat += ring * uSwell * 0.34;

  heat *= 1.0 - smoothstep(0.62, 0.98, r);
  vec4 color = shine(heat, body);
  color.rgb = clamp(color.rgb + grain(gl_FragCoord.xy) / 255.0 * step(0.002, color.a), 0.0, 1.0);
  gl_FragColor = color;
}
`;

export const STAR: Star = {
  radius: 0.33,
  swell: 0.12,
  fragment: FRAGMENT,
  comets: { count: 8, near: 1.7, far: 2.6, width: 2.1, light: 1.1 },
  dust: 520,
};
