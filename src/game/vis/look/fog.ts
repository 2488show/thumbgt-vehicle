/**
 * [光] 空气感：距离雾 + 高度雾（山谷薄雾）+ 向阳暖雾，替换 three 自带的线性雾。
 *
 * 做法：改 three 的雾着色器片段（ShaderChunk.fog_*），所有 fog: true 的材质（标准、Lambert、Basic、精灵……）都自动用上，
 * 别的包不用改材质。额外的参数放在三个「共享」uniform 里：值是普通对象（不是 THREE.Vector4），
 * three 给每个材质克隆 uniform 时不会复制它，所以改一处所有材质下一帧都生效。
 *
 * scene.fog 仍然是 THREE.Fog：near = 雾开始的距离，far 被重新解释为「特征距离」（见 presets.ts fogScale）。
 * 自己写的 ShaderMaterial 如果开了 fog，没有这三个 uniform（值为 0），就退回原来的线性雾，不会坏。
 */
import * as THREE from 'three';

/** x = 雾层底的高度（世界 y），y = 往上衰减的距离，z = 底部浓度（每米），w = 雾最浓（>0 表示新雾生效）。 */
export const HFOG = { x: 0, y: 9, z: 0.012, w: 0.9 };
/** xyz = 太阳方向，w = 向阳暖雾的量。 */
export const FOG_SUN = { x: 0, y: 0.3, z: 1, w: 0.7 };
/** 向阳一侧的雾色（线性）。 */
export const FOG_SUN_COL = { r: 1, g: 0.8, b: 0.6 };

let installed = false;

export const installLookFog = (): void => {
  if (installed) return;
  installed = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorld;
#endif
`;
  C.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  // 视空间 → 世界空间（只转方向，再加相机位置）：实例化、蒙皮的物体也对。
  vFogWorld = cameraPosition + ( vec4( mvPosition.xyz, 0.0 ) * viewMatrix ).xyz;
#endif
`;
  C.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogWorld;
  uniform vec4 uHFog;
  uniform vec4 uFogSun;
  uniform vec3 uFogSunCol;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
  vec4 lookFog( vec3 wp ) {
    vec3 ray = wp - cameraPosition;
    float dist = length( ray );
    vec3 dir = ray / max( dist, 1e-3 );
    #ifdef FOG_EXP2
      float f = 1.0 - exp( - fogDensity * fogDensity * dist * dist );
    #else
      float f = 1.0 - exp( - max( dist - fogNear, 0.0 ) / max( fogFar, 1.0 ) );
    #endif
    // 高度雾：沿视线对 浓度 = z·exp(-(y-底)/衰减) 积分（解析解）。
    float H = max( uHFog.y, 0.5 );
    float yc = max( cameraPosition.y - uHFog.x, -2.0 * H );
    float yp = max( wp.y - uHFog.x, -2.0 * H );
    float ec = exp( - yc / H );
    float ep = exp( - yp / H );
    float dy = yp - yc;
    float integ = abs( dy ) > 0.05 ? uHFog.z * dist * H * ( ec - ep ) / dy : uHFog.z * dist * ec;
    float hf = 1.0 - exp( - max( integ, 0.0 ) );
    f = 1.0 - ( 1.0 - f ) * ( 1.0 - hf );
    f = min( f, uHFog.w );
    float s = pow( max( dot( dir, uFogSun.xyz ), 0.0 ), 5.0 ) * uFogSun.w;
    return vec4( mix( fogColor, uFogSunCol, s ), f );
  }
#endif
`;
  C.fog_fragment = /* glsl */ `
#ifdef USE_FOG
  if ( uHFog.w > 0.0 ) {
    vec4 lf = lookFog( vFogWorld );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, lf.rgb, lf.a );
  } else {
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    #else
      float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    #endif
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor, fogFactor );
  }
#endif
`;
  // 把共享 uniform 加进所有内置材质（three 编译材质时从 ShaderLib 克隆 uniform；普通对象按引用共享）。
  for (const key of Object.keys(THREE.ShaderLib)) {
    const sh = (THREE.ShaderLib as Record<string, { uniforms: Record<string, THREE.IUniform> }>)[key];
    if (!sh.uniforms || !('fogColor' in sh.uniforms)) continue;
    sh.uniforms.uHFog = { value: HFOG };
    sh.uniforms.uFogSun = { value: FOG_SUN };
    sh.uniforms.uFogSunCol = { value: FOG_SUN_COL };
  }
  // 自己写 ShaderMaterial 时 merge 了 UniformsLib.fog 的，也带上（merge 时普通对象按引用）。
  const lib = THREE.UniformsLib.fog as Record<string, THREE.IUniform>;
  lib.uHFog = { value: HFOG };
  lib.uFogSun = { value: FOG_SUN };
  lib.uFogSunCol = { value: FOG_SUN_COL };
};
