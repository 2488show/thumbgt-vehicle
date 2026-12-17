/**
 * 景包：外部贴图（grass_verge、forest_floor、rock、snow_field、bark_pine）接进地面、岩石、树干材质。
 *
 * 原则：
 *  - 贴图只当“细节”：采样结果除以这张图的平均色，得到一个围绕 1 的比值，再乘到原来的顶点色 / 实例色上。
 *    所以整体色相、明暗还是原来的配色（集群说明 4 的调色），贴图只加颗粒、草茎、松针、岩石纹理，不会变脏变暗。
 *  - 世界坐标取样，两种尺度（1 倍和约 0.37 倍、错开旋转）混合，再用一个低频噪声在两者之间摆动，打散重复。
 *  - 图片异步到达：到齐之前 uOn = 0，走原来的程序化路径（地面是原来的灰度细节图），到了以后 uOn = 1。
 *    切换是 uniform 分支，不重新编译着色器。
 *  - 画质档：high 两种尺度 + 法线；mid 两种尺度、不要法线；low 只要一种尺度的颜色图。
 *  - 每个材质新增采样（high）：地面最多 6 次，岩石 4 次，树干 1 次。
 *
 * 顶点属性 aGround（vec4）：x 林下（forest_floor），y 岩石（rock），z 雪（snow_field，只有塞拉隆达混合地面用），
 * w 贴图强度（0 = 不贴，例如路面上的搓板纹、路边的立面）。底子是草（秋林）或雪（雪林）。
 */
import * as THREE from 'three';
import { visQuality } from '../quality';
import { applyCloudShadow } from '../look/cloudShadow';
import { loadTex, onTexReady, type TexName, type TexKind } from '../tex';

/* 各贴图的平均色（manifest 里实测的均色，sRGB），换成线性后取倒数，用来把采样值变成围绕 1 的比值。 */
const MEAN: Record<string, number> = {
  grass_verge: 0xa48c44,
  forest_floor: 0x6f472c,
  rock: 0x86817a,
  snow_field: 0xe7edf3,
  bark_pine: 0x58473b,
};
const invMean = (name: string): THREE.Vector3 => {
  const c = new THREE.Color(MEAN[name]);
  return new THREE.Vector3(1 / Math.max(0.02, c.r), 1 / Math.max(0.02, c.g), 1 / Math.max(0.02, c.b));
};

/** 一组贴图全部到齐后把 uniform 设成 1。 */
const whenReady = (list: [TexName, TexKind][], u: { value: number }): void => {
  let left = list.length;
  if (!left) {
    u.value = 1;
    return;
  }
  for (const [n, k] of list) {
    onTexReady(n, k, () => {
      left--;
      if (left === 0) u.value = 1;
    });
  }
};

/* ── 着色器公共片段：值噪声（打散重复用的低频摆动） ── */
const NOISE_GLSL = /* glsl */ `
float gHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float gNoise( vec2 p ) {
  vec2 i = floor( p ); vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  float a = gHash( i ), b = gHash( i + vec2( 1.0, 0.0 ) ), c = gHash( i + vec2( 0.0, 1.0 ) ), d = gHash( i + vec2( 1.0, 1.0 ) );
  return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
}
// 比值限幅后按强度向 1 收：贴图的暗缝、亮点都保留，但不会把底色推到发黑或发白。
vec3 gRatio( vec3 t, vec3 inv, float k ) { return mix( vec3( 1.0 ), clamp( t * inv, 0.25, 2.2 ), k ); }
mat2 gRot( float a ) { float c = cos( a ), s = sin( a ); return mat2( c, -s, s, c ); }
`;

/* ════════════════════════════ 地面 ════════════════════════════ */

export interface GroundOpts {
  /** 底子：秋林草地 / 雪林雪面 / 塞拉隆达（草底，按 aGround.z 混雪）。 */
  base: 'grass' | 'snow' | 'mixed';
  /** 有没有林下（forest_floor）。 */
  forest: boolean;
  /**
   * 岩石怎么投影：
   *  - 'bi'：平滑法线的地形网格，顶面 + 侧面两次采样按法线混合（不拉伸，也没有硬缝）；
   *  - 'face'：切面（每个三角形法线不变）的路肩、石壁，按面自己的平面投影，一次采样、零拉伸。
   */
  rockProj: 'bi' | 'face';
  roughness: number;
  /** 程序化回退用的细节贴图（贴图到齐前乘在顶点色上，和原来一样）。 */
  fallback?: THREE.Texture | null;
}

const GROUND_VERT = /* glsl */ `
attribute vec4 aGround;
varying vec4 vGround;
varying vec3 vGPos;
`;
const GROUND_VERT_MAIN = /* glsl */ `
vGround = aGround;
{
  vec4 gwp = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    gwp = instanceMatrix * gwp;
  #endif
  vGPos = ( modelMatrix * gwp ).xyz;
}
`;

const GROUND_FRAG_PARS = /* glsl */ `
varying vec4 vGround;
varying vec3 vGPos;
uniform float uGOn;
uniform float uGNrmOn;
uniform sampler2D tGBase;
uniform sampler2D tGForest;
uniform sampler2D tGRock;
uniform sampler2D tGSnow;
uniform sampler2D tGNrm;
uniform sampler2D tGFallback;
uniform vec3 uGBaseInv;
uniform vec3 uGForestInv;
uniform vec3 uGRockInv;
uniform vec3 uGSnowInv;
uniform vec4 uGScale; // 底子 A 尺度、底子 B 尺度、林下尺度、岩石尺度（1 / 米）
uniform float uGSnowScale;
uniform float uGStrength;
uniform float uGNrmK;
vec3 gWorldN;
${NOISE_GLSL}
`;

/** 颜色部分：替换 map_fragment。 */
const groundColorFrag = (o: GroundOpts, q: string): string => {
  const two = q !== 'low';
  const lines: string[] = [];
  lines.push(`
  gWorldN = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
  float gK = vGround.w;
  if ( uGOn > 0.5 ) {
    vec2 gp = vGPos.xz;
    float gWob = gNoise( gp * 0.027 + 3.1 ) * 0.6 + gNoise( gp * 0.081 ) * 0.4;
    vec3 gA = texture2D( tGBase, gp * uGScale.x ).rgb;
    vec3 gD = gA;`);
  if (two) {
    lines.push(`
    vec3 gB = texture2D( tGBase, gRot( 0.61 ) * gp * uGScale.y + 0.37 ).rgb;
    gD = mix( gA, gB, 0.25 + 0.5 * gWob );`);
  }
  lines.push(`
    vec3 gDet = gRatio( gD, uGBaseInv, 0.9 );`);
  if (o.forest) {
    lines.push(`
    vec3 gF = texture2D( tGForest, gRot( -0.83 ) * gp * uGScale.z + 0.71 ).rgb;
    // 林下的苔藓绿和红松针色差太跳：比值去掉四成色度，只保留明暗和一点色相
    vec3 gFr = gRatio( gF, uGForestInv, 0.85 );
    gFr = mix( vec3( dot( gFr, vec3( 0.3, 0.55, 0.15 ) ) ), gFr, 0.6 );
    gDet = mix( gDet, gFr, clamp( vGround.x, 0.0, 1.0 ) );`);
  }
  if (o.base === 'mixed') {
    lines.push(`
    vec3 gS = texture2D( tGSnow, gRot( 0.29 ) * gp * uGSnowScale ).rgb;
    gDet = mix( gDet, gRatio( gS, uGSnowInv, 1.0 ), clamp( vGround.z, 0.0, 1.0 ) );`);
  }
  if (o.rockProj === 'face') {
    // 切面：用面自己的平面坐标（法线在三角形内不变，所以没有拉伸也没有缝）
    lines.push(`
    vec3 gRef = abs( gWorldN.y ) > 0.7 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 );
    vec3 gT = normalize( cross( gRef, gWorldN ) );
    vec3 gBt = cross( gWorldN, gT );
    vec2 gRuv = vec2( dot( vGPos, gT ), dot( vGPos, gBt ) ) * uGScale.w;
    vec3 gR = texture2D( tGRock, gRuv ).rgb;`);
  } else if (two) {
    // 平滑地形：顶面（xz）和主侧面（xy 或 zy）两次采样，按法线的陡峭程度混
    lines.push(`
    vec2 gSide = abs( gWorldN.x ) > abs( gWorldN.z ) ? vGPos.zy : vGPos.xy;
    vec3 gR0 = texture2D( tGRock, gp * uGScale.w ).rgb;
    vec3 gR1 = texture2D( tGRock, gSide * uGScale.w + 0.5 ).rgb;
    vec3 gR = mix( gR0, gR1, smoothstep( 0.55, 0.85, 1.0 - abs( gWorldN.y ) ) );`);
  } else {
    lines.push(`
    vec3 gR = texture2D( tGRock, gp * uGScale.w ).rgb;`);
  }
  lines.push(`
    gDet = mix( gDet, gRatio( gR, uGRockInv, 0.95 ), clamp( vGround.y, 0.0, 1.0 ) );
    diffuseColor.rgb *= mix( vec3( 1.0 ), gDet, gK * uGStrength );
  } else {
    // 贴图还没到：和原来一样，乘程序化的灰度细节图
    ${o.fallback ? 'diffuseColor.rgb *= mix( vec3( 1.0 ), texture2D( tGFallback, vGPos.xz / 5.0 ).rgb, step( 0.001, gK ) );' : ''}
  }
`);
  return lines.join('');
};

/** 法线部分：在 normal_fragment_maps 之后，把切线空间的扰动按世界坐标的顶面投影加到法线上。 */
const GROUND_NORMAL_FRAG = /* glsl */ `
if ( uGOn > 0.5 && uGNrmOn > 0.5 ) {
  gWorldN = normalize( ( vec4( normal, 0.0 ) * viewMatrix ).xyz );
  vec3 gn = texture2D( tGNrm, vGPos.xz * uGScale.x ).xyz * 2.0 - 1.0;
  float gNk = uGNrmK * vGround.w * ( 1.0 - clamp( vGround.y, 0.0, 1.0 ) ) * ( 1.0 - clamp( vGround.z, 0.0, 1.0 ) );
  vec3 gT = normalize( vec3( 1.0, 0.0, 0.0 ) - gWorldN * gWorldN.x );
  vec3 gB = normalize( vec3( 0.0, 0.0, 1.0 ) - gWorldN * gWorldN.z );
  vec3 gW = normalize( gWorldN + ( gT * gn.x + gB * gn.y ) * gNk );
  normal = normalize( ( viewMatrix * vec4( gW, 0.0 ) ).xyz );
}
`;

/** 地面材质（MeshStandardMaterial + 贴图细节）。几何必须有 aGround 属性（见 groundAttr）。 */
export const groundMaterial = (o: GroundOpts): THREE.MeshStandardMaterial => {
  const q = visQuality();
  const useNormal = q === 'high';
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: o.roughness, metalness: 0 });
  const baseName: TexName = o.base === 'snow' ? 'snow_field' : 'grass_verge';
  const need: [TexName, TexKind][] = [[baseName, 'color'], ['rock', 'color']];
  if (o.forest) need.push(['forest_floor', 'color']);
  if (o.base === 'mixed') need.push(['snow_field', 'color']);
  const uOn = { value: 0 };
  const uNrmOn = { value: 0 };
  whenReady(need, uOn);
  if (useNormal) whenReady([[baseName, 'normal']], uNrmOn);
  const black = o.fallback ?? null;
  // 尺度（米）：草 3.6 / 9.7，林下 5，岩石 7；雪 9 / 24
  const snowBase = o.base === 'snow';
  const uniforms = {
    uGOn: uOn,
    uGNrmOn: uNrmOn,
    tGBase: { value: loadTex(baseName, 'color') },
    tGForest: { value: o.forest ? loadTex('forest_floor', 'color') : null },
    tGRock: { value: loadTex('rock', 'color') },
    tGSnow: { value: o.base === 'mixed' ? loadTex('snow_field', 'color') : null },
    tGNrm: { value: useNormal ? loadTex(baseName, 'normal') : null },
    tGFallback: { value: black },
    uGBaseInv: { value: invMean(baseName) },
    uGForestInv: { value: invMean('forest_floor') },
    uGRockInv: { value: invMean('rock') },
    uGSnowInv: { value: invMean('snow_field') },
    uGScale: { value: snowBase ? new THREE.Vector4(1 / 9, 1 / 24, 1 / 5, 1 / 7) : new THREE.Vector4(1 / 3.6, 1 / 9.7, 1 / 5, 1 / 7) },
    uGSnowScale: { value: 1 / 9 },
    uGStrength: { value: 1 },
    uGNrmK: { value: snowBase ? 0.55 : 0.8 },
  };
  mat.userData.ground = uniforms;
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${GROUND_VERT}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\n${GROUND_VERT_MAIN}`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\n${GROUND_FRAG_PARS}`)
      .replace('#include <map_fragment>', `#include <map_fragment>\n${groundColorFrag(o, q)}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${useNormal ? GROUND_NORMAL_FRAG : ''}`);
  };
  mat.customProgramCacheKey = () => `scene-ground:${o.base}:${o.forest}:${o.rockProj}:${q}:${!!o.fallback}`;
  applyCloudShadow(mat); // [收尾] 地面云影（E 包）
  return mat;
};

/** 给几何加 aGround（每个顶点 4 个数）。 */
export const setGroundAttr = (g: THREE.BufferGeometry, data: Float32Array): void => {
  g.setAttribute('aGround', new THREE.BufferAttribute(data, 4));
};

/**
 * 按顶点色给三角形汤（路肩、坡面、石壁）分类生成 aGround：颜色正好等于某个调色板颜色时归到那一类。
 * classify(r, g, b) 返回 [林下, 岩石, 雪, 强度]。
 */
export const groundAttrFromColors = (g: THREE.BufferGeometry, classify: (r: number, gg: number, b: number) => [number, number, number, number]): void => {
  const col = g.getAttribute('color');
  const n = col.count;
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const v = classify(col.getX(i), col.getY(i), col.getZ(i));
    out[i * 4] = v[0];
    out[i * 4 + 1] = v[1];
    out[i * 4 + 2] = v[2];
    out[i * 4 + 3] = v[3];
  }
  setGroundAttr(g, out);
};

/* ════════════════════════════ 岩石、雪堆（实例化） ════════════════════════════ */

/**
 * 实例化石头的贴图细节：按每个切面自己的平面投影（石头是硬切面，法线在面内不变，所以零拉伸、缝都落在棱上），
 * 世界坐标取样（相邻的崖壁块纹理连续，同一个模型的每块石头纹理都不一样）。
 * 两种尺度颜色 + 法线 + 粗糙度 = 4 次采样（high）；mid 不要法线和粗糙度；low 一种尺度。
 * 只作用在 aTint = 1 的面上（雪顶不贴岩石）。
 */
const ROCK_FRAG_PARS = /* glsl */ `
varying vec3 vGPos;
varying float vRTint;
uniform float uROn;
uniform sampler2D tRCol;
uniform sampler2D tRNrm;
uniform sampler2D tRRough;
uniform vec3 uRInv;
uniform vec2 uRScale;
uniform float uRNrmK;
vec3 rT; vec3 rB; vec3 rN; vec2 rUv;
${NOISE_GLSL}
`;

export interface RockTexOpts {
  /** 'rock'：岩石；'snow'：雪堆（只有颜色，顶面投影）。 */
  surface: 'rock' | 'snow';
  roughness: number;
}

/** 给植被材质（vegMaterial 那一套）的着色器补上石头贴图。在 vegMaterial 的 onBeforeCompile 之后调用。 */
export const patchRockShader = (sh: THREE.WebGLProgramParametersWithUniforms, o: RockTexOpts, q: string): void => {
  const two = q !== 'low';
  const nrm = q === 'high' && o.surface === 'rock';
  const name: TexName = o.surface === 'rock' ? 'rock' : 'snow_field';
  const uOn = { value: 0 };
  whenReady([[name, 'color']], uOn);
  Object.assign(sh.uniforms, {
    uROn: uOn,
    tRCol: { value: loadTex(name, 'color') },
    tRNrm: { value: nrm ? loadTex('rock', 'normal') : null },
    tRRough: { value: nrm ? loadTex('rock', 'rough') : null },
    uRInv: { value: invMean(name) },
    uRScale: { value: o.surface === 'rock' ? new THREE.Vector2(1 / 3.2, 1 / 8.5) : new THREE.Vector2(1 / 4, 1 / 11) },
    uRNrmK: { value: 0.9 },
  });
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\nvarying vec3 vGPos;\nvarying float vRTint;`)
    .replace(
      '#include <project_vertex>',
      `#include <project_vertex>
{
  vec4 gwp = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    gwp = instanceMatrix * gwp;
  #endif
  vGPos = ( modelMatrix * gwp ).xyz;
  vRTint = aTint;
}`,
    );
  const proj =
    o.surface === 'rock'
      ? `
    rN = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
    vec3 rRef = abs( rN.y ) > 0.7 ? vec3( 0.0, 0.0, 1.0 ) : vec3( 0.0, 1.0, 0.0 );
    rT = normalize( cross( rRef, rN ) );
    rB = cross( rN, rT );
    rUv = vec2( dot( vGPos, rT ), dot( vGPos, rB ) );`
      : `
    rN = normalize( ( vec4( vNormal, 0.0 ) * viewMatrix ).xyz );
    rUv = vGPos.xz;`;
  const color = `
  if ( uROn > 0.5 ) {
    ${proj}
    vec3 rA = texture2D( tRCol, rUv * uRScale.x ).rgb;
    vec3 rD = rA;
    ${two ? 'vec3 rB2 = texture2D( tRCol, gRot( 0.7 ) * rUv * uRScale.y + 0.43 ).rgb; rD = mix( rA, rB2, 0.3 + 0.4 * gNoise( rUv * 0.06 ) );' : ''}
    diffuseColor.rgb *= mix( vec3( 1.0 ), gRatio( rD, uRInv, ${o.surface === 'rock' ? '1.0' : '0.8'} ), clamp( vRTint, 0.0, 1.0 ) );
  }
`;
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>\n${ROCK_FRAG_PARS}`)
    .replace('#include <map_fragment>', `#include <map_fragment>\n${color}`);
  if (nrm) {
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
  if ( uROn > 0.5 ) roughnessFactor = mix( roughnessFactor, clamp( texture2D( tRRough, rUv * uRScale.x ).g + 0.05, 0.6, 1.0 ), clamp( vRTint, 0.0, 1.0 ) );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
  if ( uROn > 0.5 && vRTint > 0.5 ) {
    vec3 rn = texture2D( tRNrm, rUv * uRScale.x ).xyz * 2.0 - 1.0;
    vec3 rW = normalize( rN + ( rT * rn.x + rB * rn.y ) * uRNrmK );
    normal = normalize( ( viewMatrix * vec4( rW, 0.0 ) ).xyz );
  }`,
      );
  }
};

/* ════════════════════════════ 树干 ════════════════════════════ */

/**
 * 树干（aBark = 1 的顶点）：圆柱投影（物体空间的方位角 × 高度），一次颜色采样。
 * 方位角在片元里算（顶点里算会在 ±π 接缝处插值出错）；一圈正好重复两次，所以接缝处连续。
 */
export const patchBarkShader = (sh: THREE.WebGLProgramParametersWithUniforms): void => {
  const uOn = { value: 0 };
  whenReady([['bark_pine', 'color']], uOn);
  Object.assign(sh.uniforms, {
    uBOn: uOn,
    tBark: { value: loadTex('bark_pine', 'color') },
    uBInv: { value: invMean('bark_pine') },
  });
  sh.vertexShader = sh.vertexShader
    .replace('#include <common>', `#include <common>\nattribute float aBark;\nvarying float vBark;\nvarying vec3 vBObj;`)
    .replace('#include <uv_vertex>', `#include <uv_vertex>\n vBark = aBark; vBObj = position;`);
  sh.fragmentShader = sh.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
varying float vBark;
varying vec3 vBObj;
uniform float uBOn;
uniform sampler2D tBark;
uniform vec3 uBInv;`,
    )
    .replace(
      '#include <map_fragment>',
      `#include <map_fragment>
  if ( uBOn > 0.5 ) {
    vec2 bUv = vec2( atan( vBObj.z, vBObj.x ) * ( 2.0 / 6.2831853 ), vBObj.y / 0.75 );
    vec3 bT = texture2D( tBark, bUv ).rgb;
    diffuseColor.rgb *= mix( vec3( 1.0 ), clamp( bT * uBInv, 0.25, 2.2 ), clamp( vBark, 0.0, 1.0 ) * 0.95 );
  }`,
    );
};
