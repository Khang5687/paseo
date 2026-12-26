// The light of everything that glows: halos, steam, drips, beams and lamp cones. Its own file so a test can draw it.
//
// What the corners hand over is not exact inside the shape: the kind can arrive as 3.9999998 and the height as
// 1.0000001. An unrounded kind draws specks of a halo into a beam. A height over 1 makes pow() of a number under
// zero, which is "not a number", and the bloom spreads one such pixel into a dark square (about 110 px wide at Low).
export const GLOW_FRAGMENT = `
precision highp float; varying vec2 vQ; varying vec3 vC; varying float vT, vA; uniform float uTime;
void main(){
  float r = length(vQ), type = floor(vT + .5), a;
  float y = clamp(vQ.y * .5 + .5, 0., 1.);
  if (type == 1.) a = smoothstep(1., .86, r) * (.55 + .45 * r) * .9;
  else if (type == 2.) a = smoothstep(1., 0., r) * .5 * (.7 + .3 * sin(vQ.x * 4. + uTime));
  else if (type == 3.) a = smoothstep(1., .2, r) * 1.5;
  else if (type == 4.) a = exp(-vQ.x * vQ.x * 7.) * pow(1. - y, 1.5) * (.75 + .25 * sin(y * 40. - uTime * 6.)) * 2.2;
  else if (type == 5.) { float w = mix(1., .12, y); a = smoothstep(w, w * .2, abs(vQ.x)) * pow(y, .7) * .12 * (1. - smoothstep(.92, 1., y)); }
  else { float k = max(0., 1. - r); a = k * k * .55 + exp(-r * r * 18.) * .6; }
  gl_FragColor = vec4(vC * a * vA, 1.);
}`;
