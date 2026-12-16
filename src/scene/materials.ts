// Every surface is unlit: lighting is baked (spec §6.3). The few live effects are tiny shaders.
import { AdditiveBlending, Color, CustomBlending, DstColorFactor, NoBlending, OneFactor, ZeroFactor, ShaderMaterial, type Texture, Vector3, Vector4 } from 'three';

const vsUv = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** Baked day/night atlas cross-fade. uMix: 0 = day, 1 = night. */
export function bakedMaterial(day: Texture, night: Texture, mix: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uDay: { value: day }, uNight: { value: night }, uMix: { value: mix } },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDay; uniform sampler2D uNight; uniform float uMix;
      varying vec2 vUv;
      void main() {
        vec3 c = mix(texture2D(uDay, vUv).rgb, texture2D(uNight, vUv).rgb, uMix);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
        // Static display-space triangular dither: at most ~1.5 8-bit code values,
        // both themes. Breaks 8-bit output banding on the slow wall/floor gradients.
        vec2 p = gl_FragCoord.xy;
        float a = fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        float b = fract(52.9829189 * fract(dot(p + vec2(19.0, 47.0), vec2(0.00583715, 0.06711056))));
        gl_FragColor.rgb = clamp(gl_FragColor.rgb + (a + b - 1.0) * 1.5 / 255.0, 0.0, 1.0);
      }`,
  });
}

/**
 * A baked part recoloured at runtime (`rgb`, R86): it was baked with a neutral grey albedo, so
 * its texel is light times grey; times uTint (= tint / grey, linear) it is that light on the
 * tint. Shares the source's atlas and day/night uniforms, like ghostMaterial.
 */
export function tintedMaterial(src: ShaderMaterial, tint: Color): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...src.uniforms, uTint: { value: tint } },
    vertexShader: src.vertexShader,
    fragmentShader: src.fragmentShader
      .replace('uniform float uMix;', 'uniform float uMix; uniform vec3 uTint;')
      .replace('gl_FragColor = vec4(c, 1.0);', 'gl_FragColor = vec4(c * uTint, 1.0);'),
  });
}

/**
 * A see-through copy of a baked material for motion-blur trails (the spinning fan). It shares
 * the source's atlas and day/night uniforms, so theme and atlas changes reach it for free.
 */
export function ghostMaterial(src: ShaderMaterial): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...src.uniforms, uAlpha: { value: 0 } },
    vertexShader: src.vertexShader,
    fragmentShader: src.fragmentShader
      .replace('uniform float uMix;', 'uniform float uMix; uniform float uAlpha;')
      .replace('gl_FragColor = vec4(c, 1.0);', 'gl_FragColor = vec4(c, uAlpha);'),
    transparent: true,
    depthWrite: false,
  });
}

/** Live screen: canvas texture plus a cheap fresnel "glass" reflection (no env map). */
export function screenMaterial(map: Texture): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      map: { value: map },
      uBright: { value: 1 },
      uRefl: { value: new Color('#9aa3b5') },
      uReflAmt: { value: 0.1 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vN = normalize(mat3(modelMatrix) * normal);
        vV = normalize(cameraPosition - wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map; uniform float uBright; uniform vec3 uRefl; uniform float uReflAmt;
      varying vec2 vUv; varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 base = texture2D(map, vUv).rgb * uBright;
        float fr = pow(1.0 - clamp(abs(dot(normalize(vN), normalize(vV))), 0.0, 1.0), 4.0);
        // soft diagonal sheen so the glass reads as glass from off-axis
        float sheen = smoothstep(0.0, 1.0, 1.0 - abs(vUv.x - vUv.y * 0.6 - 0.25) * 2.2) * 0.25;
        // reflection only at grazing angles, so the canvas panes match the live DOM panel's black face-on
        vec3 c = base + uRefl * uReflAmt * (fr * 1.6 + sheen * fr);
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** The ring light's wash on the wall: additive, radial, runtime-tinted (spec D8). */
export function glowMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uColor: { value: new Color('#00ff82') }, uIntensity: { value: 1 }, uShape: { value: 1 } },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uIntensity; uniform float uShape; varying vec2 vUv;
      void main() {
        float d = length(vUv - 0.5) * 2.0;
        float ring = exp(-pow((d - 0.38) * 5.0, 2.0)) * 0.55;
        float wash = pow(max(1.0 - d, 0.0), 2.2) * 0.45;
        // uShape 0: flat backlight, soft only at the very edge
        vec2 e = min(vUv, 1.0 - vUv);
        float flat_ = smoothstep(0.0, 0.08, min(e.x, e.y));
        float a = mix(flat_, ring + wash, uShape) * uIntensity;
        gl_FragColor = vec4(uColor * a, a);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
}

/** Flat emissive (ring torus, LEDs). */
export function emissiveMaterial(hex: string): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uColor: { value: new Color(hex) } },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main() { gl_FragColor = vec4(uColor, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/** The window: day sky or night city, procedural (no texture). */
export function skyMaterial(mix: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: {
      uMix: { value: mix },
      uDayTop: { value: new Color('#c9d3dc') },
      uDayBot: { value: new Color('#eef0ef') },
      uNightTop: { value: new Color('#05070d') },
      uNightBot: { value: new Color('#141b2b') },
      uLit: { value: new Vector3(1.0, 0.78, 0.45) },
    },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform float uMix; uniform vec3 uDayTop, uDayBot, uNightTop, uNightBot, uLit;
      varying vec2 vUv;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      void main() {
        vec3 day = mix(uDayBot, uDayTop, vUv.y);
        vec3 night = mix(uNightBot, uNightTop, vUv.y);
        // distant blocks along the lower third, a few lit windows
        float skyline = 0.18 + 0.14 * hash(vec2(floor(vUv.x * 9.0), 3.0));
        float bldg = step(vUv.y, skyline);
        vec2 cell = floor(vec2(vUv.x * 60.0, vUv.y * 70.0));
        float lit = step(0.86, hash(cell)) * bldg;
        night = mix(night, vec3(0.03, 0.035, 0.05), bldg * 0.9) + uLit * lit * 0.55;
        day = mix(day, vec3(0.72, 0.74, 0.76), bldg * 0.5);
        gl_FragColor = vec4(mix(day, night, uMix), 1.0);
        #include <colorspace_fragment>
        vec2 p = gl_FragCoord.xy;
        float a = fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        float b = fract(52.9829189 * fract(dot(p + vec2(19.0, 47.0), vec2(0.00583715, 0.06711056))));
        gl_FragColor.rgb = clamp(gl_FragColor.rgb + (a + b - 1.0) * 1.5 / 255.0, 0.0, 1.0);
      }`,
  });
}

/**
 * A screen with live DOM *behind* the canvas: inside each UV rect (x0, x1, y0, y1; y down,
 * like the screen UVs) the fragment is fully transparent, so the pinned DOM shows through
 * and anything in front of the screen (a cat, a laptop lid) still occludes it, because
 * this surface writes depth like any other. Outside the rects it draws `map` (if any).
 */
export function windowMaterial(map: Texture | null, rects: [number, number, number, number][], base = '#050506'): ShaderMaterial {
  const r = rects.slice(0, 4).map((q) => new Vector4(...q));
  while (r.length < 4) r.push(new Vector4(2, 2, 2, 2));
  return new ShaderMaterial({
    uniforms: { map: { value: map }, uHasMap: { value: map ? 1 : 0 }, uBase: { value: new Color(base) }, uRects: { value: r } },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform sampler2D map; uniform float uHasMap; uniform vec3 uBase; uniform vec4 uRects[4];
      varying vec2 vUv;
      void main() {
        for (int i = 0; i < 4; i++) {
          vec4 q = uRects[i];
          if (vUv.x >= q.x && vUv.x <= q.y && vUv.y >= q.z && vUv.y <= q.w) { gl_FragColor = vec4(0.0); return; }
        }
        vec3 c = uHasMap > 0.5 ? texture2D(map, vUv).rgb : uBase;
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
    blending: NoBlending,
  });
}

/**
 * A baked shadow decal (floor / wall) that darkens whatever is beneath it: result = dst · src,
 * where the atlas stores white for "no shadow". uFade eases it toward white (desk raised →
 * the shadow softens and fades). Destination alpha is kept, so it never opens a window.
 */
export function shadowMaterial(day: Texture, night: Texture, mix: number): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { uDay: { value: day }, uNight: { value: night }, uMix: { value: mix }, uFade: { value: 0 } },
    vertexShader: vsUv,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDay; uniform sampler2D uNight; uniform float uMix; uniform float uFade;
      varying vec2 vUv;
      void main() {
        vec3 c = mix(texture2D(uDay, vUv).rgb, texture2D(uNight, vUv).rgb, uMix);
        gl_FragColor = vec4(mix(c, vec3(1.0), uFade), 1.0);
      }`,
    transparent: true,
    depthWrite: false,
    blending: CustomBlending,
    blendSrc: DstColorFactor,
    blendDst: ZeroFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: OneFactor,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
}
