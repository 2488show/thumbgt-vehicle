/**
 * 路面着色器共用的 GLSL 小函数：哈希、值噪声、分形噪声、sRGB 转线性。
 * 全部按世界坐标（米）取样，所以不会出现肉眼可见的贴图重复。
 */
export const ROAD_NOISE_GLSL = /* glsl */ `
float rHash12(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
vec2 rHash22(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
float rNoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = rHash12(i), b = rHash12(i + vec2(1.0, 0.0)), c = rHash12(i + vec2(0.0, 1.0)), d = rHash12(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float rFbm(vec2 p){
  float s = 0.0; float a = 0.5;
  for (int k = 0; k < 4; k++){ s += a * rNoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.1; a *= 0.5; }
  return s;
}
float rFbm2(vec2 p){ return 0.62 * rNoise(p) + 0.38 * rNoise(p * 2.13 + 3.7); }
vec3 rLin(vec3 c){ return pow(c, vec3(2.2)); }
/* 最近的胞元中心距离（碎石、叶子、裂纹用）。返回 x：到最近点的距离，y：该胞元的随机数，z：到第二近点的距离差（裂纹）。 */
vec3 rCells(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p);
  float d1 = 8.0; float d2 = 8.0; float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++){
    vec2 g = vec2(float(x), float(y));
    vec2 o = rHash22(i + g);
    vec2 r = g + o - f;
    float d = dot(r, r);
    if (d < d1){ d2 = d1; d1 = d; id = rHash12(i + g + 17.0); } else if (d < d2){ d2 = d; }
  }
  return vec3(sqrt(d1), id, sqrt(d2) - sqrt(d1));
}
`;
