import { cam } from './cam.js';
import { el } from './dom.js';
import { BOAT_EXTENTS, MAX_CAMERA_DIST, boatDimensions, framingScale, staffOffsetX, staffPosition, wavePhaseSpeed, wavelengthMeters, sceneUnitsFromMeters, gerstnerSteepness, drawnWaveAmp, CALM_SEA_FLOOR_M, staffRange, staffUnitsPer, SCENE_UNITS_PER_FT } from './geometry.js';
import { dateAtIndex, getInterpolatedState, hourOfDayAt, peakForDay, weatherAt } from './forecast.js';
import { getBoatYawForAspect } from './safety.js';
import { M_TO_FT, state } from './state.js';
import { updateReadouts } from './ui.js';
import { currentWindow } from './timeline.js';
import { lerp } from './util.js';

// --- Three.js WebGL Ocean Shader Scene ---
// Circular ocean out to 3000 units (~2.5 km), so a dozen 250-unit swells show toward the horizon.
// Rings 0.7 units apart out to 105 units (smooth wind chop near the boat), then each ring 3% farther
// than the last; 512 segments around.
const OCEAN_RADIUS = 3000;
const CAMERA_FAR = OCEAN_RADIUS + 500;

function createOceanGeometry() {
  const radii = [0];
  for (let r = 0.7; r < 105; r += 0.7) radii.push(r);
  for (let r = 105; r < OCEAN_RADIUS; r *= 1.03) radii.push(r);
  radii.push(OCEAN_RADIUS);
  const SEG = 512;
  const pos = [0, 0, 0];
  for (let i = 1; i < radii.length; i++) {
    for (let j = 0; j < SEG; j++) {
      const a = (j / SEG) * Math.PI * 2;
      pos.push(radii[i] * Math.cos(a), 0, radii[i] * Math.sin(a));
    }
  }
  const idx = [];
  const v = (ring, j) => 1 + (ring - 1) * SEG + (j % SEG); // ring >= 1
  for (let j = 0; j < SEG; j++) idx.push(0, v(1, j + 1), v(1, j));
  for (let i = 1; i < radii.length - 1; i++) {
    for (let j = 0; j < SEG; j++) {
      idx.push(v(i, j), v(i, j + 1), v(i + 1, j), v(i, j + 1), v(i + 1, j + 1), v(i + 1, j));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  return geo;
}

let renderer, scene, camera, oceanMesh, oceanMaterial, buoyGroup, staffCanvas, staffTex;
let staffBoard, staffCap, staffPole, staffFaceMat, staffKey = '';
let landMat, farSeaMat, skyMesh, skyMat, ambientLight, sunLight;
// Camera orbit pose before heave tracking; animate() adds the boat's heave each frame.
const camBase = { x: 0, y: 0, z: 0, lookY: 0 };
export { oceanMaterial, buoyGroup };
let isDragging = false;
let lastX = 0, lastY = 0;
let animId = null;
let lastFrameTime = performance.now();
let waveTime = 0;

const vertexShader = `
  uniform float uTime;
  uniform vec4 uWave1; // (dirX, dirZ, steepness, amplitude)
  uniform float uWave1Len;
  uniform vec4 uWave2; // secondary swell harmonic
  uniform float uWave2Len;
  uniform vec4 uWave3; // wind wave 1
  uniform float uWave3Len;
  uniform vec4 uWave4; // wind wave 2 (cross chop)
  uniform float uWave4Len;
  uniform vec4 uSpeeds; // crest speed of waves 1..4 (scene units/s), so crests pass at the forecast period

  varying vec3 vWorldPos;
  varying vec3 vNormal;
  varying float vElevation;

  vec3 gerstnerWave(vec4 wave, float wavelength, float c, vec3 p, inout vec3 tangent, inout vec3 binormal) {
    float k = 6.283185307 / max(wavelength, 1.5);
    vec2 d = normalize(wave.xy);
    float amp = wave.w;
    float steep = wave.z;
    float f = k * (dot(d, p.xz) - c * uTime);

    tangent += vec3(
      -d.x * d.x * (steep * sin(f)),
      d.x * (steep * cos(f)),
      -d.x * d.y * (steep * sin(f))
    );
    binormal += vec3(
      -d.x * d.y * (steep * sin(f)),
      d.y * (steep * cos(f)),
      -d.y * d.y * (steep * sin(f))
    );
    return vec3(
      d.x * (amp * cos(f)),
      amp * sin(f),
      d.y * (amp * cos(f))
    );
  }

  void main() {
    vec3 gridPos = position;
    vec3 tangent = vec3(1.0, 0.0, 0.0);
    vec3 binormal = vec3(0.0, 0.0, 1.0);
    vec3 p = gridPos;

    p += gerstnerWave(uWave1, uWave1Len, uSpeeds[0], gridPos, tangent, binormal);
    p += gerstnerWave(uWave2, uWave2Len, uSpeeds[1], gridPos, tangent, binormal);
    p += gerstnerWave(uWave3, uWave3Len, uSpeeds[2], gridPos, tangent, binormal);
    p += gerstnerWave(uWave4, uWave4Len, uSpeeds[3], gridPos, tangent, binormal);

    vec3 normal = normalize(cross(binormal, tangent));
    vec4 worldPos = modelMatrix * vec4(p, 1.0);

    vWorldPos = worldPos.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    vElevation = p.y;

    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const fragmentShader = `
  uniform vec3 uSunDir;
  uniform vec3 uDeepColor;
  uniform vec3 uMidColor;
  uniform vec3 uCrestColor;
  uniform vec3 uSkyColor;
  uniform float uSunAmount; // 0 at night or under full overcast, 1 in clear daylight
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uVisUnits;      // forecast visibility in scene units
  uniform vec3 uFarSeaColor;    // distant sea tone the plane edge blends into
  uniform float uMaxAmp;
  uniform float uFoamStrength;
  uniform float uTime;

  varying vec3 vWorldPos;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise2(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  varying vec3 vNormal;
  varying float vElevation;

  void main() {
    vec3 N = normalize(vNormal);
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 L = normalize(uSunDir);
    vec3 H = normalize(L + V);

    float normH = clamp((vElevation + uMaxAmp) / max(2.0 * uMaxAmp, 0.5), 0.0, 1.0);

    // Ocean depth-to-crest color ramp
    vec3 waterCol = mix(uDeepColor, uMidColor, smoothstep(0.12, 0.65, normH));
    waterCol = mix(waterCol, uCrestColor, smoothstep(0.58, 0.96, normH));

    // Subtle subsurface scattering on thin crests
    float sss = pow(max(dot(V, -L + N * 0.55), 0.0), 3.0) * smoothstep(0.45, 1.0, normH);
    waterCol += vec3(0.06, 0.38, 0.42) * sss;

    // Diffuse shading
    float diff = max(dot(N, L), 0.0);
    waterCol *= (0.48 + 0.52 * diff);

    // Fresnel sky reflection
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    // Capped so grazing-angle sky glare never flattens the distant swell's shading
    waterCol = mix(waterCol, uSkyColor, clamp(fresnel * 0.6, 0.0, 0.5));

    // Specular sunlight glitter
    float spec = pow(max(dot(N, H), 0.0), 180.0);
    waterCol += vec3(1.0, 0.96, 0.88) * spec * 0.72 * uSunAmount;

    // Physics-driven organic whitecap foam & breaking crests
    vec2 fuv = vWorldPos.xz * 0.42 + vec2(uTime * 0.22, -uTime * 0.14);
    float n1 = noise2(fuv);
    float n2 = noise2(fuv * 2.3 - vec2(uTime * 0.35, uTime * 0.18));
    float foamNoise = n1 * 0.65 + n2 * 0.35;

    float crestZone = smoothstep(mix(0.82, 0.56, clamp(uFoamStrength * 0.7, 0.0, 1.0)), 0.95, normH);
    float slopeBreak = smoothstep(0.04, 0.32, 1.0 - N.y);
    float lace = smoothstep(0.38, 0.72, foamNoise + crestZone * 0.42);
    float breakingCap = smoothstep(0.68, 0.92, normH + (foamNoise - 0.5) * 0.25) * uFoamStrength;
    float foam = clamp((crestZone * 0.85 + slopeBreak * 0.55) * lace * uFoamStrength + breakingCap * 0.45, 0.0, 0.95);
    waterCol = mix(waterCol, vec3(0.93, 0.97, 1.0), foam);

    // Horizon fog blend
    float dist = length(cameraPosition - vWorldPos);
    // Weather haze from forecast visibility (5% contrast left at the visibility distance),
    // then a narrow blend at the plane edge into the distant-sea tone so the edge never shows.
    float visFog = 1.0 - exp(-3.0 * dist / max(uVisUnits, 1.0));
    vec3 finalCol = mix(waterCol, uFogColor, visFog);
    float edge = smoothstep(uFogNear, uFogFar, length(vWorldPos.xz));
    finalCol = mix(finalCol, uFarSeaColor, edge);

    gl_FragColor = vec4(finalCol, 1.0);
  }
`;

const STAFF_BOARD_W = 2.4;
const STAFF_PX_PER_UNIT = 256 / STAFF_BOARD_W;
const STAFF_PAD_PX = 34; // blank board past the end marks so their labels are not cut

function staffPeakM() {
  if (state.sourceMode === 'error') return null;
  const day = dateAtIndex(state.hourly, state.hourFloat);
  const peak = day ? peakForDay(state.hourly, day) : null;
  return peak ? peak.hs : null;
}

// Board spans the staff range (see staffRange); redrawn and resized only when the range changes.
export function updateStaffTexture() {
  if (!staffCanvas) return;
  const range = staffRange(staffPeakM(), state.unit);
  const key = `${state.unit}:${range.min}:${range.max}`;
  if (key === staffKey) return;
  staffKey = key;

  const per = staffUnitsPer(state.unit);
  const boardH = (range.max - range.min) * per + 2 * STAFF_PAD_PX / STAFF_PX_PER_UNIT;
  const maxPx = renderer ? renderer.capabilities.maxTextureSize : 4096;
  staffCanvas.height = Math.min(maxPx, Math.round(boardH * STAFF_PX_PER_UNIT));

  const ctx = staffCanvas.getContext('2d');
  const W = staffCanvas.width;
  const H = staffCanvas.height;
  ctx.clearRect(0, 0, W, H);

  // High-visibility white nautical tide/wave staff board
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, H);

  const isFt = state.unit === 'ft';
  const minV = range.min;
  const maxV = range.max;
  const majorStep = range.step;
  const minorStep = isFt ? 1 : 0.5;
  const pad = STAFF_PAD_PX * H / (boardH * STAFF_PX_PER_UNIT); // same pad if the canvas was capped
  const yOf = (v) => H - pad - ((v - minV) / (maxV - minV)) * (H - 2 * pad);

  // Alternating side color blocks for instant visual height reading
  // Bands, ticks and labels sit on multiples of the step counted from 0, clipped to the board.
  const kLo = Math.floor(minV / majorStep), kHi = Math.ceil(maxV / majorStep);
  for (let k = kLo; k < kHi; k++) {
    const y0 = yOf(Math.max(minV, k * majorStep));
    const y1 = yOf(Math.min(maxV, (k + 1) * majorStep));
    ctx.fillStyle = (((k % 2) + 2) % 2 === 0) ? '#0f172a' : '#0284c7'; // colors fixed relative to 0
    ctx.fillRect(0, Math.min(y0, y1), 24, Math.abs(y0 - y1));
  }

  // Outer crisp frame
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, W - 10, H - 10);

  // Minor tick marks
  ctx.fillStyle = '#334155';
  for (let v = Math.ceil(minV / minorStep - 1e-9) * minorStep; v <= maxV + 0.001; v += minorStep) {
    const y = yOf(v);
    ctx.fillRect(22, y - 3, 24, 6);
  }

  // Mean Sea Level (0) bold teal/red highlight band
  const yZero = yOf(0);
  ctx.fillStyle = '#ccfbf1';
  ctx.fillRect(24, yZero - 26, W - 34, 52);
  ctx.fillStyle = '#0f766e';
  ctx.fillRect(0, yZero - 5, W, 10);

  // Large bold high-contrast labels
  ctx.font = '900 56px Inter, Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  for (let v = Math.ceil(minV / majorStep - 1e-9) * majorStep; v <= maxV + 0.001; v += majorStep) {
    const y = yOf(v);
    const isZero = Math.abs(v) < 0.01;
    ctx.fillStyle = isZero ? '#0f766e' : '#0f172a';
    ctx.fillRect(22, y - 5, 42, 10);

    const numStr = Number.isInteger(v) ? String(v) : v.toFixed(1);
    const lbl = `${v > 0 ? '+' : ''}${numStr}`;
    ctx.fillStyle = isZero ? '#115e59' : '#0f172a';
    ctx.fillText(lbl, W - 64, y + 2);

    ctx.font = '800 30px Inter, Arial, sans-serif';
    ctx.fillStyle = isZero ? '#0f766e' : '#475569';
    ctx.fillText(state.unit, W - 16, y + 6);
    ctx.font = '900 56px Inter, Arial, sans-serif';
  }

  // A resized canvas needs a fresh texture.
  if (staffTex) staffTex.dispose();
  staffTex = new THREE.CanvasTexture(staffCanvas);
  staffTex.anisotropy = 4;
  if (staffFaceMat) { staffFaceMat.map = staffTex; staffFaceMat.needsUpdate = true; }

  if (staffBoard) {
    const center = (range.max + range.min) / 2 * per;
    staffBoard.scale.y = boardH;
    staffBoard.position.y = center;
    staffCap.position.y = center + boardH / 2 + 0.1;
    staffPole.position.y = center - boardH / 2 - 4.95; // top tucked just under the board
  }
}

export function initWebGL() {
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  } catch (e) {
    el.webglError.style.display = 'flex';
    return false;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  el.canvasContainer.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x071b2e);

  camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 0.2, CAMERA_FAR);
  updateCameraPosition();

  // Ocean: dense near the boat, coarser with distance, for smooth Gerstner crests out to the horizon
  const geo = createOceanGeometry();

  oceanMaterial = new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader,
    wireframe: state.wireframe,
    uniforms: {
      uTime: { value: 0 },
      uWave1: { value: new THREE.Vector4(-1, 0, 0.22, 0.8) },
      uWave1Len: { value: 24.0 },
      uWave2: { value: new THREE.Vector4(-0.85, 0.5, 0.14, 0.35) },
      uWave2Len: { value: 15.0 },
      uWave3: { value: new THREE.Vector4(-0.6, -0.8, 0.2, 0.28) },
      uWave3Len: { value: 9.0 },
      uWave4: { value: new THREE.Vector4(0.3, -0.95, 0.14, 0.18) },
      uWave4Len: { value: 5.5 },
      uSpeeds: { value: new THREE.Vector4(1, 1, 1, 1) },
      uSunDir: { value: new THREE.Vector3(0.55, 0.42, -0.72).normalize() },
      uDeepColor: { value: new THREE.Color(0x032038) },
      uMidColor: { value: new THREE.Color(0x075985) },
      uCrestColor: { value: new THREE.Color(0x14b8a6) },
      uSkyColor: { value: new THREE.Color(0x3878a8) },
      uSunAmount: { value: 1 },
      uFogColor: { value: new THREE.Color(0x071b2e) },
      uFogNear: { value: OCEAN_RADIUS * 0.75 }, // edge blend into the far sea
      uFogFar: { value: OCEAN_RADIUS },
      uVisUnits: { value: 24000.0 },
      uFarSeaColor: { value: new THREE.Color(0x071b2e) },
      uMaxAmp: { value: 1.6 },
      uFoamStrength: { value: 0.62 }
    }
  });

  oceanMesh = new THREE.Mesh(geo, oceanMaterial);
  scene.add(oceanMesh);


  // Scale-Model 3D Boat (default 26' × 8.5') & Lighting
  ambientLight = new THREE.AmbientLight(0xbbe0ff, 0.85);
  scene.add(ambientLight);
  sunLight = new THREE.DirectionalLight(0xfff2d6, 1.05);
  sunLight.position.set(16, 22, 18);
  scene.add(sunLight);

  buoyGroup = createBoatMesh();
  buoyGroup.rotation.order = 'YXZ'; // Apply yaw heading first so pitch/roll match bow & beam
  buoyGroup.position.set(-2.6, 0, 0);
  buoyGroup.rotation.y = cam.theta + state.boatHeadingOffset;
  applyBoatScale();

  // Physical 3D dip/measure stick anchored into the ocean so passing waves submerge it
  staffCanvas = document.createElement('canvas');
  staffCanvas.width = 256;

  const staffGroup = new THREE.Group();
  staffGroup.position.set(staffOffsetX(state.boatLengthFt, state.boatBeamFt), 0, 0); // re-placed by updateCameraPosition

  // Double-sided opaque graduated board (depthTest/depthWrite enabled by default).
  // Unit height, scaled and placed by updateStaffTexture to the staff range.
  const boardW = STAFF_BOARD_W;
  const sideMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.4 });
  staffFaceMat = new THREE.MeshBasicMaterial();
  const boardGeo = new THREE.BoxGeometry(boardW, 1, 0.18);
  const boardMats = [sideMat, sideMat, sideMat, sideMat, staffFaceMat, staffFaceMat];
  staffBoard = new THREE.Mesh(boardGeo, boardMats);
  staffGroup.add(staffBoard);

  // Submerged steel piling pole anchored beneath the bottom of the board
  const poleGeo = new THREE.CylinderGeometry(0.14, 0.16, 10, 14);
  const poleMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.7 });
  staffPole = new THREE.Mesh(poleGeo, poleMat);
  staffGroup.add(staffPole);

  // Top cap beacon on the measure stick
  const capGeo = new THREE.BoxGeometry(boardW + 0.14, 0.22, 0.28);
  const capMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35, metalness: 0.25 });
  staffCap = new THREE.Mesh(capGeo, capMat);
  staffGroup.add(staffCap);

  // Subtle MSL (0) ring collar around the stick
  const ringGeo = new THREE.BoxGeometry(boardW + 0.24, 0.12, 0.34);
  const ringMat = new THREE.MeshBasicMaterial({ color: 0x2dd4bf });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.position.y = 0;
  staffGroup.add(ringMesh);

  scene.add(staffGroup);
  window.__waveStaffGroup = staffGroup;
  updateStaffTexture();

  scene.add(buoyGroup);

  // Sky dome: gradient, sun disc and glow, and drifting clouds whose coverage follows the
  // forecast cloud cover. It follows the camera, so it is always all around it.
  const skyGeo = new THREE.SphereGeometry(120, 48, 24);
  skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(0x04111d) },
      midColor: { value: new THREE.Color(0x0b2c49) },
      horizonColor: { value: new THREE.Color(0x1f557a) },
      cloudColor: { value: new THREE.Color(0xffffff) },
      sunDir: { value: new THREE.Vector3(0, 1, 0) },
      sunAmount: { value: 1 },
      cloudCover: { value: 0.3 },
      uTime: { value: 0 }
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 cloudColor;
      uniform vec3 sunDir;
      uniform float sunAmount;
      uniform float cloudCover;
      uniform float uTime;
      varying vec3 vPos;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
      }
      float fbm(vec2 p) {
        float v = 0.0, a = 0.5;
        for (int k = 0; k < 5; k++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
        return v;
      }
      void main() {
        vec3 dir = normalize(vPos);
        float h = dir.y;
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.25, h));
        col = mix(col, topColor, smoothstep(0.22, 0.85, h));

        // Sun: soft glow plus a bright disc, both dimmed by cloud
        float s = max(dot(dir, normalize(sunDir)), 0.0);
        col += vec3(1.0, 0.85, 0.6) * pow(s, 12.0) * 0.35 * sunAmount;
        col = mix(col, vec3(1.0, 0.97, 0.88), smoothstep(0.9993, 0.9997, s) * sunAmount * (1.0 - 0.85 * cloudCover));

        // Clouds on a flat layer overhead, thinning toward the horizon
        if (h > 0.0) {
          vec2 uv = dir.xz / (h + 0.12) * 1.6 + vec2(uTime * 0.012, uTime * 0.005);
          float n = fbm(uv);
          float c = smoothstep(1.0 - cloudCover - 0.05, 1.0 - cloudCover + 0.35, n) * smoothstep(0.0, 0.12, h);
          vec3 cc = cloudColor * (0.82 + 0.18 * n) + vec3(1.0, 0.9, 0.75) * pow(s, 6.0) * 0.25 * sunAmount;
          col = mix(col, cc, c * 0.92);
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  skyMat.depthWrite = false;
  skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -2; // drawn first, behind the land
  scene.add(skyMesh);
  scene.add(createLand());
  syncLand();

  window.addEventListener('resize', onResize);
  setupPointerControls();
  return true;
}

// Distant coastline 8 to 16 km (5 to 10 mi) off, ridges 150 to 700 m, built at true scale.
// It is far past the camera's far plane, so syncLand() shrinks it toward the camera each frame
// (a homothety about the eye): what the camera sees is unchanged, and it never moves with the boat.
const LAND_DRAW_DIST = 100;               // nearest ridge is drawn this far from the camera
const LAND_MIN_D = 8000, LAND_MAX_D = 16000; // metres
const EARTH_R = 6371000;
let landGroup;
function createLand() {
  const ARC = Math.PI * 1.4, SEGS = 260;
  const u = sceneUnitsFromMeters(1);
  const pos = [];
  const ridge = a => {
    const taper = Math.min(1, a / 0.3, (ARC - a) / 0.3);
    const dist = LAND_MIN_D + (LAND_MAX_D - LAND_MIN_D) * (0.5 + 0.5 * Math.sin(a * 2.3 + 0.7));
    const h = 380 + 200 * Math.sin(a * 5 + 1) + 110 * Math.sin(a * 13 + 2) + 50 * Math.sin(a * 29);
    const drop = dist * dist / (2 * EARTH_R); // earth curvature hides the base
    const ang = a - ARC / 2 + Math.PI;
    return { x: dist * Math.sin(ang) * u, z: dist * Math.cos(ang) * u, top: (Math.max(150, h) * taper - drop) * u, base: -drop * u - 2 };
  };
  for (let i = 0; i < SEGS; i++) {
    const p0 = ridge((i / SEGS) * ARC), p1 = ridge(((i + 1) / SEGS) * ARC);
    pos.push(p0.x, p0.base, p0.z, p1.x, p1.base, p1.z, p1.x, p1.top, p1.z,
             p0.x, p0.base, p0.z, p1.x, p1.top, p1.z, p0.x, p0.top, p0.z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  landMat = new THREE.MeshBasicMaterial({ color: 0x0a2030, side: THREE.DoubleSide, depthWrite: false });
  const mesh = new THREE.Mesh(geo, landMat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1; // after the sky, before the sea: every wave covers it
  // Flat hazy sea from the ocean plane's edge out to the coast, so the coast sits on water.
  const farSeaGeo = new THREE.CircleGeometry(LAND_MAX_D * u * 1.05, 96);
  farSeaGeo.rotateX(-Math.PI / 2);
  farSeaMat = new THREE.MeshBasicMaterial({ color: 0x0b2a42, depthWrite: false });
  const farSea = new THREE.Mesh(farSeaGeo, farSeaMat);
  farSea.frustumCulled = false;
  farSea.renderOrder = -1.5; // after the sky, before the land

  landGroup = new THREE.Group();
  landGroup.add(farSea);
  landGroup.add(mesh);
  landGroup.scale.setScalar(LAND_DRAW_DIST / (LAND_MIN_D * u));
  return landGroup;
}

function syncLand() {
  if (!landGroup) return;
  landGroup.position.copy(camera.position).multiplyScalar(1 - landGroup.scale.x);
  if (skyMesh) skyMesh.position.copy(camera.position);
}

function dirToVec2(deg) {
  // Meteorological convention: direction waves come FROM (0° = North/-Z, 90° = East/+X)
  // Propagating TOWARD is deg + 180°
  const rad = ((deg + 180) * Math.PI) / 180;
  return [Math.sin(rad), -Math.cos(rad)];
}

export function updateShaderUniforms(cur) {
  if (!oceanMaterial) return;
  const u = oceanMaterial.uniforms;

  // Visual height scale: 0.62 units per m of Hs is about true scale; then exaggerated (see geometry.js)
  // Null (no data / absent partition) renders as a minimal flat partition.
  const swellH = cur.swellH ?? 0, swellP = cur.swellP ?? 0, swellD = cur.swellD ?? 0;
  const windH = cur.windH ?? 0, windP = cur.windP ?? 0, windD = cur.windD ?? 0;
  // Error state (fetch failed, inland, out of range): perfectly flat calm sea.
  const flat = state.sourceMode === 'error';
  // Only the swell carries the calm-sea floor, so a 0 ft forecast totals a 0.1 ft sea.
  const swellAmp = flat ? 0 : drawnWaveAmp(swellH, 0.62, CALM_SEA_FLOOR_M);
  const windAmp = flat ? 0 : drawnWaveAmp(windH, 0.52, 0);
  const [sx, sz] = dirToVec2(swellD);
  const [sx2, sz2] = dirToVec2(swellD + 24);
  const [wx, wz] = dirToVec2(windD);
  const [wx2, wz2] = dirToVec2(windD - 36);

  // True deep-water wavelength L = 1.56 T^2 m at staff scale; only a zero/absent period is floored.
  const swellLen = Math.max(5.5, sceneUnitsFromMeters(wavelengthMeters(swellP)));
  const windLen = Math.max(5.5, sceneUnitsFromMeters(wavelengthMeters(windP)));

  u.uWave1.value.set(sx, sz, gerstnerSteepness(swellAmp * 0.66, swellLen), swellAmp * 0.66);
  u.uWave1Len.value = swellLen;

  u.uWave2.value.set(sx2, sz2, gerstnerSteepness(swellAmp * 0.34, swellLen * 0.68), swellAmp * 0.34);
  u.uWave2Len.value = swellLen * 0.68;

  u.uWave3.value.set(wx, wz, gerstnerSteepness(windAmp * 0.68, windLen), windAmp * 0.68);
  u.uWave3Len.value = windLen;

  u.uWave4.value.set(wx2, wz2, gerstnerSteepness(windAmp * 0.38, windLen * 0.58), windAmp * 0.38);
  u.uWave4Len.value = windLen * 0.58;

  // Crests pass at the forecast period. The secondary components keep the deep-water
  // period ratio for their shorter length (T scales with sqrt(L)).
  u.uSpeeds.value.set(
    wavePhaseSpeed(swellLen, swellP),
    wavePhaseSpeed(swellLen * 0.68, swellP * Math.sqrt(0.68)),
    wavePhaseSpeed(windLen, windP),
    wavePhaseSpeed(windLen * 0.58, windP * Math.sqrt(0.58))
  );

  u.uMaxAmp.value = Math.max(0.5, swellAmp + windAmp);
  u.uFoamStrength.value = state.foamStrength;

  // Sky and light from the forecast weather (cloud cover, day/night, visibility) when loaded;
  // otherwise clear sky with day and night from the local hour.
  const hourOfDay = hourOfDayAt(state.hourly, state.hourFloat);
  const sunElev = Math.sin(((hourOfDay - 6) / 12) * Math.PI); // peaks at noon
  const weather = weatherAt(state.hourly, state.hourFloat);
  const day = weather.day ?? Math.max(0, Math.min(1, (sunElev + 0.25) / 0.5));
  const cloud = weather.cloud === null ? 0.25 : weather.cloud / 100;
  // Haze: 0 at 30+ km visibility, 1 at 3 km or less.
  const haze = weather.visM === null ? 0.25 : Math.max(0, Math.min(1, (30000 - weather.visM) / 27000));
  const sunY = Math.max(0.12, 0.15 + sunElev * 0.55);
  const sunX = Math.cos(((hourOfDay - 6) / 12) * Math.PI) * 0.8;
  u.uSunDir.value.set(sunX, sunY, -0.55).normalize();

  // Palette: night, clear day, overcast day. Day blends clear to overcast by cloud cover,
  // then night to day by daylight.
  const pick = (night, clear, overcast) => new THREE.Color(night).lerp(new THREE.Color(clear).lerp(new THREE.Color(overcast), cloud), day);
  // Overcast water stays deep and dark green-gray: a flat gray sky reflects dimly, it does not wash it out.
  u.uDeepColor.value.copy(pick(0x03182b, 0x0a4a6e, 0x0b2a38));
  u.uMidColor.value.copy(pick(0x063f61, 0x1b7fa8, 0x1f4b5c));
  u.uSkyColor.value.copy(pick(0x163854, 0x9ccbe8, 0x56656f));
  const hazeDay = new THREE.Color(0xb9d3e3).lerp(new THREE.Color(0x8a959c), cloud);
  u.uFogColor.value.copy(new THREE.Color(0x051321).lerp(hazeDay, day));
  scene.background.copy(u.uFogColor.value);
  const sunAmount = day * (1 - 0.8 * cloud);
  u.uSunAmount.value = sunAmount;

  if (skyMat) {
    const k = skyMat.uniforms;
    k.topColor.value.copy(pick(0x04111d, 0x2c78c8, 0x6c7b87));
    k.midColor.value.copy(pick(0x0b2c49, 0x6aaee6, 0x8f9ba5));
    k.horizonColor.value.copy(pick(0x1f557a, 0xc6e0f0, 0xb3bbc1)).lerp(u.uFogColor.value, haze * 0.7);
    k.cloudColor.value.copy(pick(0x1a2633, 0xf4f7fa, 0x9ba4ab));
    k.sunDir.value.copy(u.uSunDir.value);
    k.sunAmount.value = day;
    k.cloudCover.value = cloud;
  }
  if (ambientLight) ambientLight.intensity = 0.35 + 0.55 * day;
  if (sunLight) {
    sunLight.intensity = 0.15 + 0.95 * sunAmount;
    sunLight.position.copy(u.uSunDir.value).multiplyScalar(30);
  }

  // Far sea fades into the haze; land is a darker tone washed out by distance and visibility.
  // Visibility drives the haze; with no weather data assume a 20 km day.
  u.uVisUnits.value = sceneUnitsFromMeters(weather.visM ?? 20000);
  // Distant sea: deep water seen through haze, grayer when visibility drops.
  u.uFarSeaColor.value.copy(u.uDeepColor.value).lerp(u.uFogColor.value, 0.45 + 0.5 * haze);
  if (farSeaMat) farSeaMat.color.copy(u.uFarSeaColor.value);
  if (landMat) landMat.color.copy(pick(0x02080f, 0x3d5a6c, 0x4f5c64)).lerp(u.uFogColor.value, 0.35 + 0.6 * haze);
}


function createBoatMesh() {
  const boat = new THREE.Group();

  // Single sleek hull normalized to length=1.0 (bow at +Z, transom at -Z), beam=1.0 (X axis)
  const hullShape = new THREE.Shape();
  const E = BOAT_EXTENTS; // shared with geometry.js staff clearance
  hullShape.moveTo(0, E.hullBow); // pointed bow (+Z after rotateX)
  hullShape.quadraticCurveTo(0.46, 0.22, E.hullHalfBeam, -0.14);
  hullShape.lineTo(0.44, E.hullStern);
  hullShape.lineTo(-0.44, E.hullStern);
  hullShape.lineTo(-E.hullHalfBeam, -0.14);
  hullShape.quadraticCurveTo(-0.46, 0.22, 0, E.hullBow);

  const hullGeo = new THREE.ExtrudeGeometry(hullShape, {
    depth: 0.16,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: E.hullBevel,
    bevelSegments: 2
  });
  // rotateX(+PI/2) maps (x, y, z) -> (x, -z, y): pointed bow stays cleanly at +Z
  hullGeo.rotateX(Math.PI / 2);

  const hullMat = new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.35, metalness: 0.12 });
  const hull = new THREE.Mesh(hullGeo, hullMat);
  hull.position.y = 0.08;
  boat.add(hull);

  // Pilothouse / Cabin (classic PNW offshore cruiser)
  const cabinMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.38, metalness: 0.1 });
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.16, 0.38), cabinMat);
  cabin.position.set(0, 0.175, 0.04);
  boat.add(cabin);

  // Roof overhang + radar dome
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.70, 0.03, 0.45), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 }));
  roof.position.set(0, 0.265, 0.02);
  boat.add(roof);

  const radar = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.035, 16), new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25 }));
  radar.position.set(0, 0.30, 0.04);
  boat.add(radar);

  // Tinted wrap-around windshield
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x0b2540, roughness: 0.1, metalness: 0.8 });
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(0.655, 0.085, 0.32), glassMat);
  windshield.position.set(0, 0.20, 0.075);
  boat.add(windshield);

  // Accent trim stripe on cabin sides (safety orange/amber)
  const trimMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, roughness: 0.35 });
  const trim = new THREE.Mesh(new THREE.BoxGeometry(0.665, 0.022, 0.40), trimMat);
  trim.position.set(0, 0.135, 0.03);
  boat.add(trim);

  // Twin outboards on transom (-Z)
  const motorMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.4, metalness: 0.55 });
  [-E.motorX, E.motorX].forEach(mx => {
    const cowling = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.12, E.motorDepth), motorMat);
    cowling.position.set(mx, 0.10, E.motorZ);
    boat.add(cowling);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.18, 0.05), motorMat);
    leg.position.set(mx, -0.02, E.motorZ);
    boat.add(leg);
  });

  // Subtle red/green navigation lights at bow
  const portLight = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), new THREE.MeshBasicMaterial({ color: 0xf43f5e }));
  portLight.position.set(0.34, 0.26, 0.22);
  boat.add(portLight);
  const stbdLight = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 8), new THREE.MeshBasicMaterial({ color: 0x10b981 }));
  stbdLight.position.set(-0.34, 0.26, 0.22);
  boat.add(stbdLight);

  return boat;
}

export function applyBoatScale() {
  if (!buoyGroup) return;
  const { len: lenUnits, beam: beamUnits, height: hUnits } = boatDimensions(state.boatLengthFt, state.boatBeamFt);
  buoyGroup.scale.set(beamUnits, hUnits, lenUnits);
  if (camera) updateCameraPosition();

  if (state.unit === 'ft') {
    el.vesselReadout.textContent = `${state.boatLengthFt.toFixed(1)}' × ${state.boatBeamFt.toFixed(1)}'`;
  } else {
    el.vesselReadout.textContent = `${(state.boatLengthFt / M_TO_FT).toFixed(1)} m × ${(state.boatBeamFt / M_TO_FT).toFixed(1)} m`;
  }
}

function sampleWaveHeightAt(x, z, t) {
  if (!oceanMaterial) return 0;
  const u = oceanMaterial.uniforms;
  const sp = u.uSpeeds.value;
  const waves = [
    [u.uWave1.value, u.uWave1Len.value, sp.x],
    [u.uWave2.value, u.uWave2Len.value, sp.y],
    [u.uWave3.value, u.uWave3Len.value, sp.z],
    [u.uWave4.value, u.uWave4Len.value, sp.w]
  ];
  let y = 0;
  for (const [w, len, c] of waves) {
    const k = 6.283185307 / Math.max(len, 1.5);
    const dl = Math.hypot(w.x, w.y) || 1;
    const dx = w.x / dl;
    const dz = w.y / dl;
    const f = k * ((dx * x + dz * z) - c * t);
    y += w.w * Math.sin(f);
  }
  return y;
}
export function syncAspectButtonsDisabled() {
  const lock = state.route.length >= 2 && state.playing;
  [el.viewBow, el.viewStern, el.viewPort, el.viewStbd].forEach(btn => {
    if (btn) btn.disabled = lock;
  });
}

export function updateHeadingUI(cur) {
  if (!el.seaAspectLabel || !el.boatHdgVal) return;
  const yaw = getBoatYawForAspect(cur);
  const hdg = ((180 - (yaw * 180) / Math.PI) % 360 + 360) % 360;
  const srcName = state.alignTo === 'wind' ? 'wind wave' : 'swell';
  const names = {
    bow: `Up-Sea (Bow into ${srcName})`,
    stern: `Down-Sea (Stern to ${srcName})`,
    port: `Port Beam (${srcName} on port)`,
    stbd: `Stbd Beam (${srcName} on stbd)`,
    free: 'Orbit-locked heading'
  };
  el.seaAspectLabel.textContent = (state.route.length >= 2 && state.followRouteHeading) ? 'Following Route Track' : (names[state.seaAspect] || names.bow);
  el.boatHdgVal.textContent = `HDG ${Math.round(hdg)}°`;
}

export function updateCameraPosition() {
  const y = cam.radius * Math.sin(cam.phi);
  const rXZ = cam.radius * Math.cos(cam.phi);
  const x = rXZ * Math.sin(cam.theta);
  const z = rXZ * Math.cos(cam.theta);
  const fs = framingScale(state.boatLengthFt);
  // Keep the camera inside the ocean plane at every boat size.
  const cs = Math.min(fs, MAX_CAMERA_DIST / cam.radius);
  camBase.x = x * cs; camBase.y = Math.max(2.2, y * cs); camBase.z = z * cs;
  camBase.lookY = 0.8 * fs;
  const heave = buoyGroup ? buoyGroup.position.y : 0;
  camera.position.set(camBase.x, camBase.y + heave, camBase.z);
  camera.lookAt(0, camBase.lookY + heave, 0);
  syncLand();
  if (window.__waveStaffGroup) {
    const sp = staffPosition(state.boatLengthFt, state.boatBeamFt, cam.theta);
    window.__waveStaffGroup.position.set(sp.x, 0, sp.z);
  }
  if (window.__waveStaffGroup) {
    window.__waveStaffGroup.rotation.y = Math.atan2(camera.position.x - window.__waveStaffGroup.position.x, camera.position.z);
  }
  if (buoyGroup) {
    if (state.seaAspect === 'free') {
      buoyGroup.rotation.y = cam.theta + state.boatHeadingOffset;
    } else {
      buoyGroup.rotation.y = getBoatYawForAspect(getInterpolatedState(state.hourFloat));
    }
  }
}

function onResize() {
  if (!renderer || !camera) return;
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}

function setupPointerControls() {
  const dom = renderer.domElement;
  dom.addEventListener('pointerdown', (e) => {
    isDragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    dom.setPointerCapture(e.pointerId);
  });
  dom.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    cam.theta -= dx * 0.0065;
    cam.phi = Math.max(0.14, Math.min(1.22, cam.phi + dy * 0.0055));
    updateCameraPosition();
  });
  const stopDrag = () => { isDragging = false; };
  dom.addEventListener('pointerup', stopDrag);
  dom.addEventListener('pointercancel', stopDrag);
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    cam.radius = Math.max(14, Math.min(68, cam.radius + e.deltaY * 0.025));
    updateCameraPosition();
  }, { passive: false });
}

function animate(now) {
  animId = requestAnimationFrame(animate);
  const dt = Math.min(0.05, (now - lastFrameTime) / 1000);
  lastFrameTime = now;
  waveTime += dt; // real seconds, so on-screen period matches the forecast

  if (oceanMaterial) {
    oceanMaterial.uniforms.uTime.value = waveTime;
  }
  if (skyMat) skyMat.uniforms.uTime.value = waveTime;

  if (buoyGroup) {
    const bx = buoyGroup.position.x;
    const bz = buoyGroup.position.z;
    const yaw = buoyGroup.rotation.y;
    const halfL = Math.max(1.2, state.boatLengthFt * SCENE_UNITS_PER_FT * 0.42);
    const halfB = Math.max(0.5, state.boatBeamFt * SCENE_UNITS_PER_FT * 0.44);

    const sy = Math.sin(yaw);
    const cy = Math.cos(yaw);

    const yBow   = sampleWaveHeightAt(bx + sy * halfL, bz + cy * halfL, waveTime);
    const yStern = sampleWaveHeightAt(bx - sy * halfL, bz - cy * halfL, waveTime);
    const yPort  = sampleWaveHeightAt(bx - cy * halfB, bz + sy * halfB, waveTime);
    const yStbd  = sampleWaveHeightAt(bx + cy * halfB, bz - sy * halfB, waveTime);
    const yMid   = (yBow + yStern + yPort + yStbd) * 0.25;

    const targetPitch = -Math.atan2(yBow - yStern, halfL * 2);
    const targetRoll  =  Math.atan2(yPort - yStbd, halfB * 2);

    const targetX = state.showStick ? -2.6 : 0;
    buoyGroup.position.x += (targetX - buoyGroup.position.x) * 0.14;
    buoyGroup.position.y += (yMid - buoyGroup.position.y) * 0.22;
    buoyGroup.rotation.x += (targetPitch * 0.9 - buoyGroup.rotation.x) * 0.18;
    buoyGroup.rotation.z += (targetRoll  * 0.9 - buoyGroup.rotation.z) * 0.18;

    // Camera rides the boat's heave, like footage shot from alongside.
    camera.position.y = camBase.y + buoyGroup.position.y;
    camera.lookAt(0, camBase.lookY + buoyGroup.position.y, 0);
    syncLand();
  }

  updateStaffTexture(); // no-op unless the peak-in-view range changed

  if (state.playing) {
    if (state.route.length >= 2 && state.routeTotalNm > 0.001) {
      const durHrs = Math.max(0.05, state.routeTotalNm / Math.max(1, state.boatSpeedKts));
      const maxSpan = Math.max(0.05, Math.min(durHrs, Math.max(0, state.hourly.length - 1) - state.routeStartHour));
      // Smooth ~12s full trip playback at 1x (6s at 2x, 3s at 4x)
      const stepHrs = (maxSpan / 12.0) * dt * state.speed;
      state.hourFloat += stepHrs;
      const endHr = Math.min(state.routeStartHour + maxSpan, currentWindow().end);
      if (state.hourFloat >= endHr) {
        state.hourFloat = state.routeStartHour;
      }
    } else {
      // ~6 forecast hours per second at 1x: the whole 7 days in about 28 s (today in about 4 s)
      const win = currentWindow();
      state.hourFloat += dt * 6 * state.speed;
      if (state.hourFloat >= win.end || state.hourFloat < win.start) state.hourFloat = win.start;
    }
    updateReadouts();
  }

  renderer.render(scene, camera);
}

export function restartLoop() {
  if (animId) cancelAnimationFrame(animId);
  lastFrameTime = performance.now();
  animate(lastFrameTime);
}
