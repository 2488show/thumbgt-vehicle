/**
 * One full-screen pass after the scene: radial motion blur (sharp in the middle, streaked towards the edges,
 * stronger with speed) and a vignette. This is most of what makes a low camera read as fast.
 */
import * as THREE from 'three';

export class Post {
  private target: THREE.WebGLRenderTarget;
  private readonly quad: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly mat: THREE.ShaderMaterial;
  /** 0..1 blur strength, 0..1 vignette. */
  blur = 0;
  vignette = 0.55;
  /** Where the blur radiates from, in screen uv (the car, roughly). */
  readonly centre = new THREE.Vector2(0.5, 0.42);
  enabled = true;

  constructor(private readonly renderer: THREE.WebGLRenderer) {
    this.target = new THREE.WebGLRenderTarget(4, 4, { samples: 4, depthBuffer: true });
    this.mat = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: { tMap: { value: this.target.texture }, uBlur: { value: 0 }, uVig: { value: 0.5 }, uCentre: { value: this.centre }, uAspect: { value: 1 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        precision highp float;
        varying vec2 vUv;
        uniform sampler2D tMap;
        uniform float uBlur, uVig, uAspect;
        uniform vec2 uCentre;
        void main(){
          vec2 d = vUv - uCentre;
          vec2 dd = vec2(d.x * uAspect, d.y);
          float r = length(dd);
          // Nothing near the car; growing to the edges.
          float k = uBlur * smoothstep(0.16, 0.75, r) * 0.11;
          vec3 c = vec3(0.0);
          float w = 0.0;
          for (int i = 0; i < 9; i++) {
            float t = float(i) / 8.0;
            float wi = 1.0 - t * 0.6;
            c += texture2D(tMap, vUv - d * k * t).rgb * wi;
            w += wi;
          }
          c /= w;
          c *= 1.0 - uVig * smoothstep(0.35, 0.95, r);
          gl_FragColor = vec4(c, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  private readonly size = new THREE.Vector2();

  /** Match the off-screen picture to the canvas. Checked every frame: a canvas can change size without telling us. */
  resize(): void {
    const s = this.renderer.getDrawingBufferSize(this.size);
    const w = Math.max(4, Math.round(s.x));
    const h = Math.max(4, Math.round(s.y));
    if (this.target.width !== w || this.target.height !== h) this.target.setSize(w, h);
    this.mat.uniforms.uAspect.value = w / h;
  }

  render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (!this.enabled) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      return;
    }
    this.resize();
    // If the off-screen picture cannot be made the size of the screen, draw straight to the screen instead.
    if (this.target.width < 64 || this.target.height < 64) {
      this.renderer.setRenderTarget(null);
      this.renderer.render(scene, camera);
      return;
    }
    this.mat.uniforms.uBlur.value = this.blur;
    this.mat.uniforms.uVig.value = this.vignette;
    this.renderer.setRenderTarget(this.target);
    this.renderer.render(scene, camera);
    this.renderer.setRenderTarget(null);
    this.renderer.render(this.scene, this.cam);
  }

  dispose(): void {
    this.target.dispose();
    this.mat.dispose();
    this.quad.geometry.dispose();
  }
}
