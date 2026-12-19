import * as THREE from './vendor/three/three.module.min.js';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { RoomEnvironment } from './vendor/three/RoomEnvironment.js';
import { animateStringChange } from './string-change-animation.mjs?v=3';
import { GraphMinesweeper, chooseSolverAction } from './graph-minesweeper.mjs?v=5';

const MOBILE_BP = 680;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);
const tmpKeyRight = new THREE.Vector3();

const canvas = document.getElementById('planet-canvas');
const mineCounterEl = document.getElementById('mine-counter');
const handleEl = document.getElementById('brand-handle');
const srStatusEl = document.getElementById('sr-status');
const fallbackEl = document.getElementById('webgl-fallback');
const resetBtn = document.getElementById('reset-btn');
const solverBtn = document.getElementById('solver-btn');
const solverLabelEl = document.getElementById('solver-label');
const idleFillEl = document.getElementById('idle-fill');
const themeBtn = document.getElementById('theme-btn');

const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduceMotion = reduceMotionQuery.matches;

let cancelHandleAnim = null;
if (!reduceMotion) {
    cancelHandleAnim = animateStringChange('@boredcity', 10, str => { handleEl.textContent = str; });
}

let announceTimer = 0;
function announce(msg) {
    if (announceTimer) clearTimeout(announceTimer);
    srStatusEl.textContent = '';
    announceTimer = setTimeout(() => {
        announceTimer = 0;
        srStatusEl.textContent = msg;
    }, 60);
}

// =========================================================================
// 1. Exact Relaxed Goldberg Polyhedron (Frequency 6 -> 362 Cells)
//    12 Pentagons + 350 Hexagons with spherical relaxation + fixed seams
// =========================================================================
function buildGoldbergSphere(freq = 6) {
    const phi = (1 + Math.sqrt(5)) / 2;
    const baseVerts = [
        [-1, phi, 0], [1, phi, 0], [-1, -phi, 0], [1, -phi, 0],
        [0, -1, phi], [0, 1, phi], [0, -1, -phi], [0, 1, -phi],
        [phi, 0, -1], [phi, 0, 1], [-phi, 0, -1], [-phi, 0, 1]
    ].map(v => new THREE.Vector3(...v).normalize());

    const baseFaces = [
        [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
        [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
        [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
        [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
    ];

    const verts = [];
    const vertMap = new Map();
    const getVertIdx = vec => {
        const n = vec.clone().normalize();
        const key = `${Math.round(n.x * 1e4)},${Math.round(n.y * 1e4)},${Math.round(n.z * 1e4)}`;
        if (vertMap.has(key)) return vertMap.get(key);
        const idx = verts.length;
        verts.push(n);
        vertMap.set(key, idx);
        return idx;
    };

    const faces = [];
    for (const [ai, bi, ci] of baseFaces) {
        const A = baseVerts[ai], B = baseVerts[bi], C = baseVerts[ci];
        const grid = [];
        for (let i = 0; i <= freq; i++) {
            const row = [];
            for (let j = 0; j <= freq - i; j++) {
                const k = freq - i - j;
                const p = new THREE.Vector3()
                    .addScaledVector(A, i / freq)
                    .addScaledVector(B, j / freq)
                    .addScaledVector(C, k / freq);
                row.push(getVertIdx(p));
            }
            grid.push(row);
        }
        for (let i = 0; i < freq; i++) {
            for (let j = 0; j < freq - i; j++) {
                const v0 = grid[i][j];
                const v1 = grid[i + 1][j];
                const v2 = grid[i][j + 1];
                faces.push([v0, v1, v2]);
                if (j + 1 < freq - i) {
                    const v3 = grid[i + 1][j + 1];
                    faces.push([v1, v3, v2]);
                }
            }
        }
    }

    const adjSets = Array.from({ length: verts.length }, () => new Set());
    const vertFaces = Array.from({ length: verts.length }, () => []);

    faces.forEach((f, fi) => {
        const [a, b, c] = f;
        adjSets[a].add(b); adjSets[a].add(c);
        adjSets[b].add(a); adjSets[b].add(c);
        adjSets[c].add(a); adjSets[c].add(b);
        vertFaces[a].push(fi);
        vertFaces[b].push(fi);
        vertFaces[c].push(fi);
    });

    // 14 passes of spherical relaxation even out tile areas around the 12 pentagons
    for (let pass = 0; pass < 14; pass++) {
        const next = verts.map((v, i) => {
            const avg = new THREE.Vector3();
            for (const nb of adjSets[i]) avg.add(verts[nb]);
            avg.divideScalar(adjSets[i].size);
            return v.clone().lerp(avg, 0.42).normalize();
        });
        for (let i = 0; i < verts.length; i++) verts[i] = next[i];
    }

    const faceCentroids = faces.map(([a, b, c]) =>
        new THREE.Vector3().add(verts[a]).add(verts[b]).add(verts[c]).divideScalar(3).normalize()
    );

    const tiles = verts.map((normal, idx) => {
        const up = Math.abs(normal.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
        const tangentX = new THREE.Vector3().crossVectors(up, normal).normalize();
        const tangentY = new THREE.Vector3().crossVectors(normal, tangentX).normalize();

        const corners = vertFaces[idx]
            .map(fi => {
                const pt = faceCentroids[fi];
                const rel = pt.clone().sub(normal);
                const ang = Math.atan2(rel.dot(tangentY), rel.dot(tangentX));
                return { pt, ang };
            })
            .sort((a, b) => a.ang - b.ang)
            .map(x => x.pt);

        return {
            id: idx,
            normal,
            tangentX,
            tangentY,
            corners,
            neighbors: Array.from(adjSets[idx])
        };
    });

    return { tiles, adjacency: tiles.map(t => t.neighbors) };
}

function insetPolygon2D(pts, dist) {
    const n = pts.length;
    const lines = [];
    for (let i = 0; i < n; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % n];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        lines.push({ px: a.x + nx * dist, py: a.y + ny * dist, dx, dy });
    }
    const out = [];
    for (let i = 0; i < n; i++) {
        const l1 = lines[(i - 1 + n) % n];
        const l2 = lines[i];
        const det = l1.dx * l2.dy - l1.dy * l2.dx;
        if (Math.abs(det) < 1e-6) {
            out.push({ x: l2.px, y: l2.py });
        } else {
            const t = ((l2.px - l1.px) * l2.dy - (l2.py - l1.py) * l2.dx) / det;
            out.push({ x: l1.px + t * l1.dx, y: l1.py + t * l1.dy });
        }
    }
    return out;
}

function mergePosNormalGeometries(geos) {
    let totalVerts = 0;
    for (const g of geos) totalVerts += g.attributes.position.count;
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (const g of geos) {
        const p = g.attributes.position.array;
        pos.set(p, offset);
        norm.set(g.attributes.normal.array, offset);
        offset += p.length;
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    return merged;
}

function buildTrafficConeGeometry(s) {
    const parts = [];
    const addColored = (rawGeo, hex) => {
        const g = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
        const c = new THREE.Color(hex);
        const count = g.attributes.position.count;
        const cols = new Float32Array(count * 3);
        for (let i = 0; i < count * 3; i += 3) {
            cols[i] = c.r;
            cols[i + 1] = c.g;
            cols[i + 2] = c.b;
        }
        g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        parts.push(g);
    };

    const base = new THREE.BoxGeometry(0.19 * s, 0.19 * s, 0.026 * s);
    base.translate(0, 0, 0.013 * s);
    addColored(base, '#e4520d');

    const body = new THREE.CylinderGeometry(0.024 * s, 0.08 * s, 0.275 * s, 12);
    body.rotateX(Math.PI / 2);
    body.translate(0, 0, 0.026 * s + 0.1375 * s);
    addColored(body, '#ff6d1a');

    const bandTop = new THREE.CylinderGeometry(0.042 * s, 0.0525 * s, 0.052 * s, 12, 1, true);
    bandTop.rotateX(Math.PI / 2);
    bandTop.translate(0, 0, 0.205 * s);
    addColored(bandTop, '#ffffff');

    const bandBot = new THREE.CylinderGeometry(0.0615 * s, 0.0705 * s, 0.044 * s, 12, 1, true);
    bandBot.rotateX(Math.PI / 2);
    bandBot.translate(0, 0, 0.112 * s);
    addColored(bandBot, '#ffffff');

    let totalVerts = 0;
    for (const g of parts) totalVerts += g.attributes.position.count;
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    const col = new Float32Array(totalVerts * 3);
    let off = 0;
    for (const g of parts) {
        const p = g.attributes.position.array;
        pos.set(p, off);
        norm.set(g.attributes.normal.array, off);
        col.set(g.attributes.color.array, off);
        off += p.length;
        g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return merged;
}

// =========================================================================
// 2. Three.js Renderer + One-Shot RoomEnvironment + Context Recovery
// =========================================================================
let renderer;
try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
} catch {
    try {
        renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true });
    } catch (err) {
        console.error('WebGL initialization failed:', err);
        document.documentElement.dataset.fallback = 'webgl';
        canvas.hidden = true;
        mineCounterEl.hidden = true;
        document.querySelector('.hud-right')?.setAttribute('hidden', '');
        document.querySelector('.control-tray')?.setAttribute('hidden', '');
        const reason = document.getElementById('fallback-reason');
        if (reason) reason.textContent = 'Interactive 3D Minesweeper requires WebGL';
        fallbackEl.hidden = false;
        throw new Error('WebGL unavailable');
    }
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < MOBILE_BP ? 1.75 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;

const scene = new THREE.Scene();
let envRT = null;
let fallbackHemi = null;
function rebuildEnvironment() {
    try {
        if (envRT) { envRT.dispose(); envRT = null; }
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envScene = new RoomEnvironment();
        envRT = pmrem.fromScene(envScene, 0.04);
        scene.environment = envRT.texture;
        envScene.dispose();
        pmrem.dispose();
        if (fallbackHemi) { scene.remove(fallbackHemi); fallbackHemi = null; }
    } catch (err) {
        console.warn('IBL unavailable, using direct lighting fallback:', err);
        scene.environment = null;
        if (!fallbackHemi) {
            fallbackHemi = new THREE.HemisphereLight('#fff9ef', '#3a455a', 0.9);
            scene.add(fallbackHemi);
        }
    }
}
rebuildEnvironment();

const camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.1, 100);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = !reduceMotion;
controls.dampingFactor = 0.065;
controls.enablePan = false;
controls.rotateSpeed = 0.72;

function fitCameraToViewport() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w < 1 || h < 1) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    const isMobile = w < MOBILE_BP;
    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    // On mobile portrait, frame tighter (~74% planet width) and shift target slightly down to balance 2-row header vs bottom tray
    const radius = isMobile ? 3.55 : 4.55;
    const dist = Math.max(radius / Math.sin(vFov / 2), radius / Math.sin(hFov / 2)) * (isMobile ? 1.05 : 1.04);

    controls.target.set(0, isMobile ? -0.12 : 0, 0);
    if (camera.position.lengthSq() > 0.01) {
        camera.position.normalize().multiplyScalar(dist);
    } else {
        camera.position.set(0.35, 0.25, 0.9).normalize().multiplyScalar(dist);
    }
    controls.minDistance = dist * 0.44;
    controls.maxDistance = dist * 1.45;
    controls.update();
}

const keyLight = new THREE.DirectionalLight('#fff8ec', 1.45);
keyLight.position.set(8, 12, 10);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight('#b9cde8', 0.55);
fillLight.position.set(-10, -6, -4);
scene.add(fillLight);

// =========================================================================
// 3. Batched Goldberg Planet (~10 Draw Calls Total)
// =========================================================================
const PLANET_RADIUS = 2.65;
const FREQ = 6;
const CELL_SCALE = 4 / FREQ;
const TILE_DEPTH = 0.12 * CELL_SCALE + 0.035;
const SEAM_GAP = 0.022;
const MINE_COUNT = 54;

const { tiles: geoTiles, adjacency } = buildGoldbergSphere(FREQ);
const TILE_COUNT = geoTiles.length;
const game = new GraphMinesweeper(adjacency, MINE_COUNT);

const planetGroup = new THREE.Group();
scene.add(planetGroup);

const coreMat = new THREE.MeshStandardMaterial({
    color: '#1b1d22',
    emissive: '#000000',
    emissiveIntensity: 0.35,
    roughness: 0.55,
    metalness: 0.28
});
const coreMesh = new THREE.Mesh(new THREE.SphereGeometry(PLANET_RADIUS * 0.935, 40, 32), coreMat);
planetGroup.add(coreMesh);

// Single white-alpha texture per Enso ring; uColor tints cleanly to black (day) or white (night)
function makeEnsoAlphaTexture(opts) {
    const {
        size = 1024,
        seedInit = 42197,
        baseWidth = 56,
        startAng = Math.PI * 0.58,
        sweep = Math.PI * 1.86,
        bristles = 72,
        dryness = 0.0,
        radiusFrac = 0.395
    } = opts;

    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const ctx = c.getContext('2d');
    const cx = size / 2;
    const cy = size / 2;
    const sc = size / 1024;

    let seed = seedInit >>> 0;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
    };

    const baseR = size * radiusFrac;
    const steps = 260;
    const wobPhaseA = rand() * Math.PI * 2;
    const wobPhaseB = rand() * Math.PI * 2;

    const radiusAt = u =>
        baseR +
        Math.sin(u * Math.PI * 2 + wobPhaseA) * (6.5 * sc) +
        Math.cos(u * Math.PI * 3 + wobPhaseB) * (3.5 * sc);

    const widthAt = u => {
        const head = Math.min(1, Math.pow(u / 0.035, 0.55));
        const body = 1.0 + 0.22 * Math.sin(u * Math.PI * 1.35 + wobPhaseA * 0.3) - 0.16 * Math.sin(u * Math.PI * 3.2);
        const tail = u > 0.72 ? Math.max(0.06, 1 - Math.pow((u - 0.72) / 0.28, 1.35)) : 1;
        return baseWidth * sc * head * body * tail;
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const coreOpacity = Math.max(0.25, 0.92 - dryness * 0.55);
    for (let s = 0; s < steps; s++) {
        const u0 = s / steps;
        const u1 = (s + 1) / steps;
        const a0 = startAng + u0 * sweep;
        const a1 = startAng + u1 * sweep;
        const r0 = radiusAt(u0);
        const r1 = radiusAt(u1);
        const w = widthAt(u0) * (0.68 - dryness * 0.2);
        const alpha = u0 < 0.72 ? coreOpacity : Math.max(0, coreOpacity * (1 - (u0 - 0.72) / 0.26));
        if (alpha <= 0.01) continue;

        ctx.strokeStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = Math.max(1, w);
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a0) * r0, cy + Math.sin(a0) * r0);
        ctx.lineTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1);
        ctx.stroke();
    }

    for (let b = 0; b < bristles; b++) {
        const relOffset = (b / (bristles - 1) - 0.5) * 1.26 + (rand() - 0.5) * 0.04;
        const edgeDist = Math.abs(relOffset) * 2;
        const bristleW = (1.1 + rand() * 3.1) * sc * (1.25 - Math.min(0.85, edgeDist * 0.65));
        const dryFreq = 7 + rand() * 14;
        const dryPhase = rand() * Math.PI * 2;
        const tailReach = 0.76 + rand() * 0.24;
        const baseAlpha = (0.36 + rand() * 0.56) * (edgeDist > 0.85 ? 0.66 : 1);

        const isStray = edgeDist > 0.94;
        const strayStart = isStray ? 0.08 + rand() * 0.45 : 0.005;
        const strayEnd = isStray ? Math.min(1, strayStart + 0.18 + rand() * 0.35) : tailReach;

        let drawing = false;
        ctx.strokeStyle = `rgba(255, 255, 255, ${baseAlpha.toFixed(3)})`;
        ctx.lineWidth = Math.max(0.8, bristleW);
        ctx.beginPath();

        for (let s = 0; s <= steps; s++) {
            const u = s / steps;
            if (u < strayStart || u > strayEnd) {
                if (drawing) { ctx.stroke(); ctx.beginPath(); drawing = false; }
                continue;
            }

            const wetness =
                1.0 -
                dryness * 0.32 -
                edgeDist * 0.48 -
                Math.max(0, (u - 0.55) / 0.45) * 0.62 +
                Math.sin(u * dryFreq + dryPhase) * 0.28 +
                Math.cos(u * dryFreq * 2.1 - dryPhase) * 0.14;

            if (wetness < 0.22) {
                if (drawing) { ctx.stroke(); ctx.beginPath(); drawing = false; }
                continue;
            }

            const ang = startAng + u * sweep;
            const w = widthAt(u);
            const r = radiusAt(u) + relOffset * w + Math.sin(u * 18 + b) * (edgeDist * 2.2 * sc);
            const px = cx + Math.cos(ang) * r;
            const py = cy + Math.sin(ang) * r;

            if (!drawing) {
                ctx.moveTo(px, py);
                drawing = true;
            } else {
                ctx.lineTo(px, py);
            }
        }
        if (drawing) ctx.stroke();
    }

    const dots = Math.round(24 * (1 - dryness * 0.4));
    for (let d = 0; d < dots; d++) {
        const u = d < dots / 2 ? rand() * 0.06 : rand() * 0.92;
        const ang = startAng + u * sweep;
        const w = widthAt(u);
        const r = radiusAt(u) + (rand() - 0.5) * w * 1.45;
        const dotR = (0.9 + rand() * 2.2) * sc;
        ctx.fillStyle = `rgba(255, 255, 255, ${(0.42 + rand() * 0.44).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, dotR, 0, Math.PI * 2);
        ctx.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 8;
    return tex;
}

const ENSO_VERT = /* glsl */ `
    uniform float uTime;
    uniform float uAmp;
    uniform float uPhase;
    uniform float uWaveSpeed;
    uniform float uInnerR;
    uniform float uOuterR;
    varying vec2 vUv;
    varying float vWave;

    void main() {
        vUv = uv;
        vec3 pos = position;
        float r = length(pos.xy);
        float radFrac = clamp((r - uInnerR) / (uOuterR - uInnerR), 0.0, 1.0);
        float theta = atan(pos.y, pos.x);
        float ts = uTime * uWaveSpeed;

        float w1 = sin(theta * 2.0 - ts * 0.65 + uPhase) * 0.095;
        float w2 = cos(theta * 3.0 + ts * 0.44 - uPhase * 0.7) * 0.05;
        float w3 = sin(theta * 5.0 - ts * 0.30 + uPhase * 1.3 + radFrac * 1.6) * 0.022;
        float elev = (w1 + w2 + w3) * (0.72 + 0.28 * radFrac) * uAmp;

        pos.z += elev;
        vWave = elev;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
    }
`;

const ENSO_FRAG = /* glsl */ `
    uniform sampler2D uMap;
    uniform vec3 uColor;
    uniform float uOpacity;
    varying vec2 vUv;
    varying float vWave;

    void main() {
        float mask = texture2D(uMap, vUv).a;
        if (mask < 0.01) discard;
        // Sharpen brush grain slightly so light-on-dark strokes stay calligraphic rather than milky
        float grain = pow(mask, 0.88);
        float alpha = grain * uOpacity * clamp(0.94 + vWave * 0.25, 0.78, 1.05);
        gl_FragColor = vec4(uColor, alpha);
    }
`;

const RING_SPECS = [
    {
        innerMul: 1.12, outerMul: 1.66,
        tiltX: Math.PI * 0.34, tiltY: 0.20, tiltBreath: 0.014, tiltSpeed: 0.26,
        spinSpeed: 0.038, wavePhase: 0.0, waveSpeed: 1.0, waveAmp: 1.0,
        opacityDay: 0.44, opacityNight: 0.42,
        texOpts: { size: window.innerWidth < MOBILE_BP ? 512 : 1024, seedInit: 42197, baseWidth: 56, startAng: Math.PI * 0.58, sweep: Math.PI * 1.86, bristles: 72, dryness: 0.0, radiusFrac: 0.395 }
    },
    {
        innerMul: 1.20, outerMul: 1.72,
        tiltX: Math.PI * 0.355, tiltY: 0.16, tiltBreath: 0.016, tiltSpeed: 0.21,
        spinSpeed: -0.025, wavePhase: 2.15, waveSpeed: 0.84, waveAmp: 1.1,
        opacityDay: 0.28, opacityNight: 0.26,
        texOpts: { size: 512, seedInit: 89123, baseWidth: 34, startAng: Math.PI * 1.26, sweep: Math.PI * 1.78, bristles: 52, dryness: 0.42, radiusFrac: 0.405 }
    },
    {
        innerMul: 1.16, outerMul: 1.76,
        tiltX: Math.PI * 0.325, tiltY: 0.24, tiltBreath: 0.012, tiltSpeed: 0.32,
        spinSpeed: 0.019, wavePhase: 4.35, waveSpeed: 1.16, waveAmp: 0.85,
        opacityDay: 0.20, opacityNight: 0.19,
        texOpts: { size: 512, seedInit: 17389, baseWidth: 22, startAng: Math.PI * 1.88, sweep: Math.PI * 1.92, bristles: 42, dryness: 0.65, radiusFrac: 0.41 }
    }
];

const ENSO_DAY_COL = new THREE.Color('#000000');
const ENSO_NIGHT_COL = new THREE.Color('#ffffff');

const ensoRings = RING_SPECS.map(cfg => {
    const innerR = PLANET_RADIUS * cfg.innerMul;
    const outerR = PLANET_RADIUS * cfg.outerMul;
    const geo = new THREE.RingGeometry(innerR, outerR, 128, 6);
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
        uv.setXY(i, pos.getX(i) / (outerR * 2) + 0.5, pos.getY(i) / (outerR * 2) + 0.5);
    }

    const tex = makeEnsoAlphaTexture(cfg.texOpts);
    const mat = new THREE.ShaderMaterial({
        uniforms: {
            uMap: { value: tex },
            uColor: { value: ENSO_DAY_COL.clone() },
            uTime: { value: 0 },
            uOpacity: { value: cfg.opacityDay },
            uAmp: { value: reduceMotion ? 0 : cfg.waveAmp },
            uPhase: { value: cfg.wavePhase },
            uWaveSpeed: { value: cfg.waveSpeed },
            uInnerR: { value: innerR },
            uOuterR: { value: outerR }
        },
        vertexShader: ENSO_VERT,
        fragmentShader: ENSO_FRAG,
        transparent: true,
        side: THREE.DoubleSide,
        depthWrite: false
    });

    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = cfg.tiltX;
    mesh.rotation.y = cfg.tiltY;
    planetGroup.add(mesh);

    return { cfg, mesh, mat };
});

const PALETTES = {
    day: {
        core: new THREE.Color('#1c1f24'),
        coreEmissive: new THREE.Color('#000000'),
        unrevealed: new THREE.Color('#e8e0d2'),
        hover: new THREE.Color('#efc178'),
        neighborHint: new THREE.Color('#dfd0b6'),
        holdTint: new THREE.Color('#f08c55'),
        revealed: new THREE.Color('#22262e'),
        revealedHover: new THREE.Color('#303642'),
        flaggedCap: new THREE.Color('#e5b89a'),
        won: new THREE.Color('#1e785a'),
        lostMine: new THREE.Color('#dc442b'),
        lostOther: new THREE.Color('#703028'),
        envIntensity: 0.65
    },
    night: {
        core: new THREE.Color('#8e9ab0'),
        coreEmissive: new THREE.Color('#3b4559'),
        unrevealed: new THREE.Color('#4e5970'),
        hover: new THREE.Color('#ebb967'),
        neighborHint: new THREE.Color('#5e6b84'),
        holdTint: new THREE.Color('#f28146'),
        revealed: new THREE.Color('#161b24'),
        revealedHover: new THREE.Color('#222a38'),
        flaggedCap: new THREE.Color('#4a403c'),
        won: new THREE.Color('#279670'),
        lostMine: new THREE.Color('#e84a36'),
        lostOther: new THREE.Color('#4a2020'),
        envIntensity: 0.85
    }
};

const prefersDarkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let theme = prefersDarkQuery.matches ? 'night' : 'day';
let userOverrodeTheme = false;
document.documentElement.dataset.theme = theme;

// --- 3A. 1 Merged BufferGeometry for all 362 beveled tiles ---
const tileStates = [];
const normalsFlat = new Float32Array(TILE_COUNT * 3);
const tempGeos = [];
const basisMat = new THREE.Matrix4();
const placeMat = new THREE.Matrix4();
const unitScale = new THREE.Vector3(1, 1, 1);
let totalTileVerts = 0;

for (let i = 0; i < TILE_COUNT; i++) {
    const gt = geoTiles[i];
    normalsFlat[i * 3] = gt.normal.x;
    normalsFlat[i * 3 + 1] = gt.normal.y;
    normalsFlat[i * 3 + 2] = gt.normal.z;

    const raw2D = gt.corners.map(pt => {
        const rel = pt.clone().sub(gt.normal).multiplyScalar(PLANET_RADIUS);
        return { x: rel.dot(gt.tangentX), y: rel.dot(gt.tangentY) };
    });
    const inset2D = insetPolygon2D(raw2D, SEAM_GAP);

    const shape = new THREE.Shape();
    inset2D.forEach((p, idx) => {
        if (idx === 0) shape.moveTo(p.x, p.y);
        else shape.lineTo(p.x, p.y);
    });
    shape.closePath();

    const g = new THREE.ExtrudeGeometry(shape, {
        depth: TILE_DEPTH,
        bevelEnabled: true,
        bevelThickness: 0.018 * CELL_SCALE,
        bevelSize: 0.013 * CELL_SCALE,
        bevelSegments: 1
    });
    g.translate(0, 0, -TILE_DEPTH * 0.5);

    basisMat.makeBasis(gt.tangentX, gt.tangentY, gt.normal);
    const quat = new THREE.Quaternion().setFromRotationMatrix(basisMat);
    // Give each tile's traffic cone a deterministic organic random twist so bases aren't rigidly aligned
    const coneTwist = ((Math.sin(i * 127.1 + 311.7) * 43758.5453) % 1) * Math.PI * 2;
    const coneQuat = quat.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), coneTwist));
    placeMat.compose(gt.normal.clone().multiplyScalar(PLANET_RADIUS), quat, unitScale);
    g.applyMatrix4(placeMat);

    const vCount = g.attributes.position.count;
    tempGeos.push(g);

    tileStates.push({
        id: i,
        normal: gt.normal,
        quat,
        coneQuat,
        neighbors: gt.neighbors,
        vertStart: totalTileVerts,
        vertCount: vCount,
        elev: 0,
        targetElev: 0,
        vel: 0,
        pendingAt: 0,
        pendingVel: 0,
        flagScale: 0,
        targetFlagScale: 0,
        mineScale: 0,
        targetMineScale: 0,
        mineVel: 0,
        color: PALETTES[theme].unrevealed.clone(),
        targetColor: PALETTES[theme].unrevealed.clone(),
        colorDirty: true,
        clue: 0
    });
    totalTileVerts += vCount;
}

const mergedTileGeo = mergePosNormalGeometries(tempGeos);
for (const g of tempGeos) g.dispose();
tempGeos.length = 0;

const tilePosAttr = mergedTileGeo.attributes.position;
const tilePosArr = tilePosAttr.array;
const baseTilePos = new Float32Array(tilePosArr);
tilePosAttr.setUsage(THREE.DynamicDrawUsage);

const tileColArr = new Float32Array(totalTileVerts * 3);
const tileColAttr = new THREE.BufferAttribute(tileColArr, 3);
tileColAttr.setUsage(THREE.DynamicDrawUsage);
mergedTileGeo.setAttribute('color', tileColAttr);

// Matte ceramic roughness (0.56) prevents harsh specular glare washing out numerals
const sharedTileMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.56,
    metalness: 0.06,
    envMapIntensity: PALETTES[theme].envIntensity
});
const mergedTilesMesh = new THREE.Mesh(mergedTileGeo, sharedTileMat);
mergedTilesMesh.frustumCulled = false;
planetGroup.add(mergedTilesMesh);

// --- 3B. Instanced 3D Orange Traffic Cones (1 Draw Call) ---
const trafficConeGeo = buildTrafficConeGeometry(CELL_SCALE);
const trafficConeMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.34,
    metalness: 0.08,
    envMapIntensity: 0.85
});
const ironMat = new THREE.MeshStandardMaterial({
    color: '#1d1f26',
    roughness: 0.28,
    metalness: 0.82,
    envMapIntensity: 1.1
});

const flagConeInst = new THREE.InstancedMesh(trafficConeGeo, trafficConeMat, TILE_COUNT);
flagConeInst.count = 0;
flagConeInst.frustumCulled = false;
planetGroup.add(flagConeInst);

// --- 3C. Instanced Sculpted 3D Naval Spiked Mines ---
const mineBodyGeo = new THREE.SphereGeometry(0.115 * CELL_SCALE, 12, 10);
const mineRingGeo = new THREE.TorusGeometry(0.116 * CELL_SCALE, 0.018 * CELL_SCALE, 6, 18);
const SPIKE_DIRS = [
    [0, 0, 1],
    [0.72, 0, 0.69], [-0.72, 0, 0.69], [0, 0.72, 0.69], [0, -0.72, 0.69],
    [0.707, 0.707, 0.12], [-0.707, 0.707, 0.12], [0.707, -0.707, 0.12], [-0.707, -0.707, 0.12]
].map(v => new THREE.Vector3(...v).normalize());

const spikeGeos = [];
const upY = new THREE.Vector3(0, 1, 0);
for (const dir of SPIKE_DIRS) {
    const sg = new THREE.ConeGeometry(0.028 * CELL_SCALE, 0.095 * CELL_SCALE, 5).toNonIndexed();
    sg.translate(0, 0.14 * CELL_SCALE, 0);
    const q = new THREE.Quaternion().setFromUnitVectors(upY, dir);
    sg.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(q));
    spikeGeos.push(sg);
}
const mergedMineSpikesGeo = mergePosNormalGeometries(spikeGeos);
for (const sg of spikeGeos) sg.dispose();

const mineHotMat = new THREE.MeshStandardMaterial({
    color: '#d9381e',
    emissive: '#ff4824',
    emissiveIntensity: 0.95,
    roughness: 0.24,
    metalness: 0.45
});
const mineGlowRingMat = new THREE.MeshStandardMaterial({
    color: '#ff6338',
    emissive: '#ff451c',
    emissiveIntensity: 1.3,
    roughness: 0.2,
    metalness: 0.3
});

const mineBodyInst = new THREE.InstancedMesh(mineBodyGeo, ironMat, MINE_COUNT);
const mineSpikesInst = new THREE.InstancedMesh(mergedMineSpikesGeo, ironMat, MINE_COUNT);
const mineRingInst = new THREE.InstancedMesh(mineRingGeo, mineGlowRingMat, MINE_COUNT);
mineBodyInst.count = 0;
mineSpikesInst.count = 0;
mineRingInst.count = 0;
mineBodyInst.frustumCulled = false;
mineSpikesInst.frustumCulled = false;
mineRingInst.frustumCulled = false;
planetGroup.add(mineBodyInst, mineSpikesInst, mineRingInst);

const hotMineMesh = new THREE.Mesh(mineBodyGeo, mineHotMat);
hotMineMesh.visible = false;
planetGroup.add(hotMineMesh);

// --- 3D. Instanced Color-Coded Clue Numerals (SRGB + dark halo + font-ready redraw) ---
const CLUE_COLORS = {
    1: '#64dfd0', // high-contrast aqua
    2: '#aad86e', // crisp sage-lime
    3: '#f7a55b', // warm amber
    4: '#ff857e', // WCAG AA + Protanopia-safe coral
    5: '#db8df2', // bright orchid
    6: '#f8da6b'  // warm gold
};

function drawNumCanvas(c, sym) {
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    ctx.font = '600 82px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Subtle dark halo keeps numerals crisp even under direct studio light
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(12, 15, 22, 0.72)';
    ctx.strokeText(String(sym), 64, 68);
    ctx.fillStyle = CLUE_COLORS[sym] || '#ffffff';
    ctx.fillText(String(sym), 64, 68);
}

const decalGeo = new THREE.PlaneGeometry(0.41 * CELL_SCALE, 0.41 * CELL_SCALE);
const clueInstMeshes = {};
const clueCanvasRefs = [];

for (let d = 1; d <= 6; d++) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    drawNumCanvas(c, d);
    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    tex.colorSpace = THREE.SRGBColorSpace;
    clueCanvasRefs.push({ d, c, tex });

    const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 1,
        depthWrite: false
    });
    const inst = new THREE.InstancedMesh(decalGeo, mat, TILE_COUNT);
    inst.count = 0;
    inst.frustumCulled = false;
    planetGroup.add(inst);
    clueInstMeshes[d] = inst;
}

// Re-bake clue textures once JetBrains Mono finishes loading on cold cache
if (document.fonts?.ready) {
    document.fonts.ready.then(() => {
        for (const item of clueCanvasRefs) {
            drawNumCanvas(item.c, item.d);
            item.tex.needsUpdate = true;
        }
        requestRender();
    });
}

// =========================================================================
// 4. Game State Sync & Shockwaves
// =========================================================================
const IDLE_AUTO_MS = 15000;
const IDLE_RING_CIRC = 2 * Math.PI * 6;

let autoMode = false;
let lastActivityAt = performance.now();
let lastDashStr = '';
let hoveredId = -1;
let holdTileId = -1; // Touch hold-to-flag visual preview
let hasUserHovered = false;
let userInteracting = false;
let focusNormal = null;
let restartTimer = null;
let lastHitMineId = -1;
let cluesDirty = true;
let flagsDirty = true;

function markUserActivity() {
    lastActivityAt = performance.now();
}

function updateMineReadout() {
    mineCounterEl.classList.remove('state-won', 'state-lost');
    resetBtn.classList.remove('attention');
    if (game.status === 'won') {
        mineCounterEl.textContent = 'CLEARED';
        mineCounterEl.classList.add('state-won');
        resetBtn.classList.add('attention');
    } else if (game.status === 'lost') {
        mineCounterEl.textContent = 'DETONATED';
        mineCounterEl.classList.add('state-lost');
        resetBtn.classList.add('attention');
    } else {
        const rem = game.mineCount - game.flaggedCount;
        mineCounterEl.textContent = `${rem} MINE${Math.abs(rem) === 1 ? '' : 'S'}`;
    }
}

function refreshAllVisuals() {
    const pal = PALETTES[theme];
    coreMat.color.copy(pal.core);
    coreMat.emissive.copy(pal.coreEmissive);
    for (const r of ensoRings) {
        r.mat.uniforms.uColor.value.copy(theme === 'night' ? ENSO_NIGHT_COL : ENSO_DAY_COL);
        r.mat.uniforms.uOpacity.value = theme === 'night' ? r.cfg.opacityNight : r.cfg.opacityDay;
    }
    sharedTileMat.envMapIntensity = pal.envIntensity;
    updateMineReadout();

    // Keep post-mortem clues >= 0.88 opacity so all clues (3, 4, 5) remain WCAG AA legible on loss
    const clueOpacity = game.status === 'lost' ? 0.88 : 1.0;
    for (let d = 1; d <= 6; d++) {
        clueInstMeshes[d].material.opacity = clueOpacity;
    }

    const activeHoverId = autoMode || game.status === 'won' || game.status === 'lost' ? -1 : hoveredId;
    canvas.classList.toggle('tile-hover', activeHoverId >= 0 && !isDragging);
    const hoverTile = activeHoverId >= 0 ? tileStates[activeHoverId] : null;
    const hoverNeighbors =
        hoverTile && (!game.revealed[activeHoverId] || game.clues[activeHoverId] > 0)
            ? hoverTile.neighbors
            : null;

    for (let i = 0; i < TILE_COUNT; i++) {
        const t = tileStates[i];
        const rev = game.revealed[i];
        const flag = game.flagged[i];
        const clue = game.clues[i];
        let nextClue = 0;
        let nextColor = pal.unrevealed;
        let nextElev = 0;
        let nextFlag = 0;
        let nextMine = 0;

        if (game.status === 'won') {
            nextColor = pal.won;
            nextFlag = game.isMine[i] ? 1 : 0;
            nextElev = 0.06;
        } else if (game.status === 'lost') {
            if (game.isMine[i]) {
                const isHit = i === game.hitMineId;
                nextColor = isHit ? pal.lostMine : pal.revealed;
                nextElev = isHit ? -0.1 : -0.06;
                nextMine = isHit ? 1.38 : 1.0;
            } else {
                nextColor = rev ? pal.revealed : pal.lostOther;
                nextElev = rev ? -0.11 : 0;
                // Keep revealed clues visible on loss for post-mortem inspection!
                nextClue = rev && clue > 0 ? Math.min(6, clue) : 0;
            }
        } else if (rev) {
            const isChordHover = i === activeHoverId && clue > 0;
            nextColor = isChordHover ? pal.revealedHover : pal.revealed;
            nextElev = isChordHover ? -0.075 : -0.11;
            nextClue = clue > 0 ? Math.min(6, clue) : 0;
        } else if (i === holdTileId) {
            nextColor = pal.holdTint;
            nextElev = 0.14;
            nextFlag = flag ? 1 : 0;
        } else if (flag) {
            nextColor = pal.flaggedCap;
            nextElev = 0.05;
            nextFlag = 1;
        } else if (i === activeHoverId) {
            nextColor = pal.hover;
            nextElev = 0.11;
        } else if (hoverNeighbors && hoverNeighbors.includes(i)) {
            nextColor = pal.neighborHint;
            nextElev = 0.03;
        }

        if (
            Math.abs(t.targetColor.r - nextColor.r) > 0.001 ||
            Math.abs(t.targetColor.g - nextColor.g) > 0.001 ||
            Math.abs(t.targetColor.b - nextColor.b) > 0.001
        ) {
            t.targetColor.copy(nextColor);
            t.colorDirty = true;
        }
        t.targetElev = nextElev;
        if (t.targetFlagScale !== nextFlag) {
            t.targetFlagScale = nextFlag;
            flagsDirty = true;
        }
        t.targetMineScale = nextMine;

        if (t.clue !== nextClue) {
            t.clue = nextClue;
            cluesDirty = true;
        }
    }
    requestRender();
}

function queueSphereShockwave(epicId, isWin = false) {
    if (reduceMotion) return;
    const now = performance.now();
    const epicN = tileStates[epicId]?.normal || tileStates[0].normal;
    for (let i = 0; i < TILE_COUNT; i++) {
        const t = tileStates[i];
        const dot = Math.max(-1, Math.min(1, t.normal.dot(epicN)));
        const ang = Math.acos(dot);
        t.pendingAt = now + ang * 135;
        t.pendingVel = isWin ? 0.085 : Math.max(0.045, 0.26 * (1 - ang / Math.PI));
    }
}

function handleRevealResult(res, originId) {
    if (res.changed.length === 0) return;

    if (!reduceMotion) {
        const now = performance.now();
        for (let k = 0; k < res.changed.length; k++) {
            const item = res.changed[k];
            const t = tileStates[item.id];
            t.pendingAt = now + Math.min(item.depth * 22, 220);
            t.pendingVel = -0.085;
        }
    }

    if (res.status === 'lost') {
        lastHitMineId = game.hitMineId;
    }

    refreshAllVisuals();

    if (res.status === 'won') {
        if (!autoMode) announce('Planet cleared! Press R or New Game to play again.');
        queueSphereShockwave(originId, true);
        if (autoMode) scheduleRestart(3200);
    } else if (res.status === 'lost') {
        if (!autoMode) announce('Mine detonated. Press R or New Game to restart.');
        const epicId = game.hitMineId >= 0 ? game.hitMineId : originId;
        if (!reduceMotion) {
            for (let i = 0; i < TILE_COUNT; i++) {
                if (game.isMine[i]) tileStates[i].mineVel += i === epicId ? 0.34 : 0.2;
            }
        }
        queueSphereShockwave(epicId, false);
        if (autoMode) scheduleRestart(3200);
    }
}

function scheduleRestart(ms) {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
        restartTimer = null;
        resetPlanet(true);
    }, ms);
}

function resetPlanet(silent = false) {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    clearTouchTimers();
    game.reset();
    focusNormal = null;
    for (let i = 0; i < TILE_COUNT; i++) {
        tileStates[i].targetElev = 0;
        if (!reduceMotion) tileStates[i].vel = Math.max(tileStates[i].vel, 0.05);
        tileStates[i].pendingAt = 0;
    }
    refreshAllVisuals();
    if (!silent) announce(`New game started. ${MINE_COUNT} mines hidden.`);
}

// =========================================================================
// 5. Analytical O(1) Sphere Picking + Bulletproof Multi-Touch & Long-Press
// =========================================================================
const raycaster = new THREE.Raycaster();
const ptr = new THREE.Vector2();
const PICK_SPHERE = new THREE.Sphere(new THREE.Vector3(0, 0, 0), PLANET_RADIUS + 0.04);
const hitPt = new THREE.Vector3();

const activePointers = new Set();
let downPos = { x: 0, y: 0 };
let isDragging = false;
let wasMultiTouch = false;
let longPressTimer = null;
let holdPreviewTimer = null;
let longPressTriggered = false;
let lastTouchFlagAt = 0;

function clearTouchTimers() {
    if (longPressTimer) { clearTimeout(longPressTimer); longPressTimer = null; }
    if (holdPreviewTimer) { clearTimeout(holdPreviewTimer); holdPreviewTimer = null; }
    if (holdTileId >= 0) {
        holdTileId = -1;
        refreshAllVisuals();
    }
}

function setAutoMode(enabled, shouldAnnounce = false) {
    autoMode = enabled;
    if (!autoMode && restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
    }
    if (autoMode) {
        if (hoveredId >= 0) {
            hoveredId = -1;
            refreshAllVisuals();
        }
        if (game.status === 'won' || game.status === 'lost') {
            resetPlanet(true);
        }
    }
    updateSolverBtn();
    syncSolverTimer();
    if (shouldAnnounce) {
        announce(autoMode ? 'Auto-solver enabled' : 'Manual mode enabled');
    }
}

function flagOrChordByUser(id) {
    if (game.status === 'won' || game.status === 'lost') return;
    markUserActivity();
    if (autoMode) setAutoMode(false);
    if (game.revealed[id]) {
        handleRevealResult(game.chord(id), id);
    } else {
        const res = game.toggleFlag(id);
        if (res !== null) {
            if (!reduceMotion) tileStates[id].vel += 0.06;
            refreshAllVisuals();
        }
    }
}

function pickTileAt(clientX, clientY) {
    ptr.x = (clientX / window.innerWidth) * 2 - 1;
    ptr.y = -(clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(ptr, camera);
    if (!raycaster.ray.intersectSphere(PICK_SPHERE, hitPt)) return -1;

    hitPt.normalize();
    const hx = hitPt.x, hy = hitPt.y, hz = hitPt.z;
    let bestId = -1;
    let bestDot = -2;
    for (let i = 0; i < TILE_COUNT; i++) {
        const o = i * 3;
        const d = normalsFlat[o] * hx + normalsFlat[o + 1] * hy + normalsFlat[o + 2] * hz;
        if (d > bestDot) {
            bestDot = d;
            bestId = i;
        }
    }
    return bestId;
}

const getDragThreshold = evt => (evt.pointerType === 'touch' ? 12 : 8);

canvas.addEventListener('pointermove', evt => {
    if (activePointers.size > 0 && Math.hypot(evt.clientX - downPos.x, evt.clientY - downPos.y) > getDragThreshold(evt)) {
        if (!isDragging) {
            isDragging = true;
            canvas.classList.remove('tile-hover');
            canvas.classList.add('dragging');
            clearTouchTimers();
            if (hoveredId >= 0) {
                hoveredId = -1;
                refreshAllVisuals();
            }
        }
    }
    if (evt.pointerType === 'touch' || isDragging) return;
    const hitId = pickTileAt(evt.clientX, evt.clientY);
    if (hitId >= 0) hasUserHovered = true;
    if (hitId !== hoveredId) {
        markUserActivity();
        hoveredId = hitId;
        refreshAllVisuals();
    }
});

canvas.addEventListener('pointerleave', () => {
    canvas.classList.remove('tile-hover');
    if (hoveredId >= 0) {
        hoveredId = -1;
        refreshAllVisuals();
    }
});

canvas.addEventListener('pointerdown', evt => {
    activePointers.add(evt.pointerId);
    hasUserHovered = true;
    userInteracting = true;
    markUserActivity();

    if (activePointers.size > 1) {
        wasMultiTouch = true;
        clearTouchTimers();
        return;
    }

    isDragging = false;
    wasMultiTouch = false;
    longPressTriggered = false;
    clearTouchTimers();

    downPos.x = evt.clientX;
    downPos.y = evt.clientY;

    if (evt.pointerType === 'touch' || evt.pointerType === 'pen') {
        const startId = pickTileAt(evt.clientX, evt.clientY);
        if (startId >= 0 && game.status !== 'won' && game.status !== 'lost' && !game.revealed[startId]) {
            holdPreviewTimer = setTimeout(() => {
                holdPreviewTimer = null;
                holdTileId = startId;
                refreshAllVisuals();
            }, 120);

            longPressTimer = setTimeout(() => {
                longPressTimer = null;
                if (game.status === 'won' || game.status === 'lost' || game.revealed[startId]) {
                    clearTouchTimers();
                    return;
                }
                holdTileId = -1;
                longPressTriggered = true;
                lastTouchFlagAt = performance.now();
                navigator.vibrate?.(18);
                flagOrChordByUser(startId);
            }, 380);
        }
    }
});

// Listen on window so drags released over HUD or outside viewport never leak activePointers
window.addEventListener('pointerup', evt => {
    if (!activePointers.has(evt.pointerId)) return;
    activePointers.delete(evt.pointerId);
    clearTouchTimers();

    const wasPinch = wasMultiTouch;
    const wasDrag = isDragging;
    if (activePointers.size === 0) {
        userInteracting = false;
        isDragging = false;
        wasMultiTouch = false;
        canvas.classList.remove('dragging');
    }

    if (wasPinch || wasDrag || longPressTriggered) {
        if (activePointers.size === 0) longPressTriggered = false;
        return;
    }
    if (evt.target !== canvas) return;
    if (Math.hypot(evt.clientX - downPos.x, evt.clientY - downPos.y) > getDragThreshold(evt)) return;
    if (evt.button !== 0 || evt.ctrlKey) return;

    const id = pickTileAt(evt.clientX, evt.clientY);
    if (id < 0) return;

    if (game.status === 'won' || game.status === 'lost') return;

    if (autoMode) setAutoMode(false);
    markUserActivity();

    if (game.revealed[id]) handleRevealResult(game.chord(id), id);
    else handleRevealResult(game.reveal(id), id);
});

function resetPointerState() {
    activePointers.clear();
    userInteracting = false;
    isDragging = false;
    wasMultiTouch = false;
    longPressTriggered = false;
    canvas.classList.remove('dragging');
    clearTouchTimers();
}

window.addEventListener('pointercancel', evt => {
    if (!activePointers.has(evt.pointerId)) return;
    resetPointerState();
});
window.addEventListener('blur', resetPointerState);

canvas.addEventListener('contextmenu', evt => {
    evt.preventDefault();
    if (performance.now() - lastTouchFlagAt < 700) return;
    const id = pickTileAt(evt.clientX, evt.clientY);
    if (id < 0) return;
    flagOrChordByUser(id);
});

canvas.addEventListener('wheel', markUserActivity, { passive: true });

// Direct keyboard orbiting & shortcuts scoped to canvas (with modifier & repeat guards)
canvas.addEventListener('keydown', evt => {
    if (evt.metaKey || evt.ctrlKey || evt.altKey) return;
    markUserActivity();

    const orbitStep = 0.14;
    if (evt.key === 'ArrowLeft' || evt.key === 'ArrowRight') {
        evt.preventDefault();
        hasUserHovered = true;
        if (hoveredId >= 0) { hoveredId = -1; refreshAllVisuals(); }
        camera.position.applyAxisAngle(Y_AXIS, evt.key === 'ArrowLeft' ? orbitStep : -orbitStep);
        controls.update();
        requestRender();
        return;
    }
    if (evt.key === 'ArrowUp' || evt.key === 'ArrowDown') {
        evt.preventDefault();
        hasUserHovered = true;
        if (hoveredId >= 0) { hoveredId = -1; refreshAllVisuals(); }
        tmpKeyRight.crossVectors(camera.position, Y_AXIS);
        if (tmpKeyRight.lengthSq() > 1e-6) {
            tmpKeyRight.normalize();
            const curPolar = Math.acos(Math.max(-1, Math.min(1, camera.position.y / camera.position.length())));
            const delta = evt.key === 'ArrowUp' ? -orbitStep : orbitStep;
            const nextPolar = Math.max(0.18, Math.min(Math.PI - 0.18, curPolar + delta));
            camera.position.applyAxisAngle(tmpKeyRight, curPolar - nextPolar);
            controls.update();
            requestRender();
        }
        return;
    }

    if (evt.repeat) return;
    if (evt.key === ' ') {
        evt.preventDefault();
        toggleAutoMode();
    }
});

// Global R shortcut so "Press R or New Game to play again" works regardless of focus
window.addEventListener('keydown', evt => {
    if (evt.metaKey || evt.ctrlKey || evt.altKey || evt.repeat) return;
    if (evt.key !== 'r' && evt.key !== 'R') return;
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
    markUserActivity();
    resetPlanet();
});

// =========================================================================
// 6. Controls (Manual/Auto + 15s Idle Ring, New, OS-Default Theme Icon)
// =========================================================================
function updateSolverBtn() {
    solverLabelEl.textContent = autoMode ? 'AUTO' : 'MANUAL';
    solverBtn.classList.toggle('active', autoMode);
    solverBtn.setAttribute(
        'aria-label',
        autoMode ? 'AUTO — switch to manual mode' : 'MANUAL — switch to auto-solver'
    );
    if (!autoMode) {
        lastDashStr = IDLE_RING_CIRC.toFixed(1);
        idleFillEl.style.strokeDashoffset = lastDashStr;
    }
}

function toggleAutoMode() {
    markUserActivity();
    setAutoMode(!autoMode, true);
}

updateSolverBtn();
solverBtn.addEventListener('click', toggleAutoMode);

function syncThemeIcon() {
    const label = theme === 'day' ? 'Switch to dark theme' : 'Switch to light theme';
    themeBtn.title = label;
    themeBtn.setAttribute('aria-label', label);
}
syncThemeIcon();

themeBtn.addEventListener('click', () => {
    markUserActivity();
    userOverrodeTheme = true;
    theme = theme === 'day' ? 'night' : 'day';
    document.documentElement.dataset.theme = theme;
    syncThemeIcon();
    refreshAllVisuals();
    announce(theme === 'night' ? 'Dark theme enabled' : 'Light theme enabled');
});

prefersDarkQuery.addEventListener?.('change', evt => {
    if (userOverrodeTheme) return;
    theme = evt.matches ? 'night' : 'day';
    document.documentElement.dataset.theme = theme;
    syncThemeIcon();
    refreshAllVisuals();
});

reduceMotionQuery.addEventListener?.('change', evt => {
    reduceMotion = evt.matches;
    controls.enableDamping = !reduceMotion;
    if (reduceMotion && cancelHandleAnim) {
        cancelHandleAnim();
        cancelHandleAnim = null;
    }
    for (const r of ensoRings) {
        r.mat.uniforms.uAmp.value = reduceMotion ? 0 : r.cfg.waveAmp;
    }
    if (reduceMotion) {
        stopLoop();
        requestRender();
    } else {
        startLoop();
    }
});

resetBtn.addEventListener('click', () => {
    markUserActivity();
    resetPlanet();
});

// Run solver interval ONLY while Auto mode is active, tab is visible, and WebGL context is alive
let solverIntervalId = 0;
let contextLost = false;
function syncSolverTimer() {
    const shouldRun = autoMode && !document.hidden && !contextLost;
    if (shouldRun && !solverIntervalId) {
        solverIntervalId = setInterval(() => {
            if (document.hidden || !autoMode || userInteracting) return;
            if (game.status === 'won' || game.status === 'lost') return;
            const action = chooseSolverAction(game);
            if (!action) return;

            focusNormal = tileStates[action.id].normal;

            if (action.type === 'flag') {
                game.setFlag(action.id, true);
                if (!reduceMotion) tileStates[action.id].vel = Math.max(tileStates[action.id].vel, 0.06);
                refreshAllVisuals();
            } else if (action.type === 'unflag') {
                game.setFlag(action.id, false);
                if (!reduceMotion) tileStates[action.id].vel = Math.max(tileStates[action.id].vel, 0.04);
                refreshAllVisuals();
            } else {
                const res = game.reveal(action.id);
                handleRevealResult(res, action.id);
            }
        }, 560);
    } else if (!shouldRun && solverIntervalId) {
        clearInterval(solverIntervalId);
        solverIntervalId = 0;
    }
}

// =========================================================================
// 7. Zero-Allocation, Frame-Rate-Independent 60fps/120fps Loop
// =========================================================================
const tmpPos = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpSpin = new THREE.Quaternion();
const tmpMat = new THREE.Matrix4();
const tmpCamDir = new THREE.Vector3();
const tmpAxis = new THREE.Vector3();

const FLAG_Z_OFF = TILE_DEPTH * 0.5 + 0.014;
const MINE_Z_OFF = TILE_DEPTH * 0.5 + 0.095 * CELL_SCALE;
const DECAL_Z_OFF = TILE_DEPTH * 0.5 + 0.025;
const clueCounts = new Int32Array(7);

let rafId = 0;
let lastFrameMs = 0;
let simTime = 0;
let inAnimate = false;

function requestRender() {
    if (document.hidden || contextLost || rafId) return;
    lastFrameMs = 0;
    rafId = requestAnimationFrame(animate);
}

controls.addEventListener('change', () => {
    if (reduceMotion && !inAnimate) requestRender();
});

function animate(frameMs) {
    rafId = 0;
    if (!reduceMotion && !document.hidden && !contextLost) {
        rafId = requestAnimationFrame(animate);
    }
    const dt = lastFrameMs ? Math.min(0.05, Math.max(0.001, (frameMs - lastFrameMs) / 1000)) : 1 / 60;
    lastFrameMs = frameMs;
    if (!reduceMotion) simTime += dt;

    const dt60 = dt * 60;
    const damp78 = Math.pow(0.78, dt60);
    const damp72 = Math.pow(0.72, dt60);
    const colLerp = 1 - Math.pow(1 - 0.18, dt60);
    const flagLerp = 1 - Math.pow(1 - 0.22, dt60);

    for (const r of ensoRings) {
        r.mat.uniforms.uTime.value = simTime;
        if (!reduceMotion) {
            r.mesh.rotation.z = simTime * r.cfg.spinSpeed;
            r.mesh.rotation.x = r.cfg.tiltX + Math.sin(simTime * r.cfg.tiltSpeed + r.cfg.wavePhase) * r.cfg.tiltBreath;
        }
    }

    if (!autoMode && !hasUserHovered && !userInteracting && !reduceMotion) {
        camera.position.applyAxisAngle(Y_AXIS, dt * 0.14);
    } else if (autoMode && focusNormal && !userInteracting && !reduceMotion) {
        const curDist = camera.position.length();
        tmpCamDir.copy(camera.position).divideScalar(curDist);
        const dot = Math.max(-1, Math.min(1, tmpCamDir.dot(focusNormal)));
        if (dot < 0.62) {
            tmpAxis.crossVectors(tmpCamDir, focusNormal);
            if (tmpAxis.lengthSq() < 1e-6) tmpAxis.copy(Math.abs(tmpCamDir.y) > 0.9 ? X_AXIS : Y_AXIS);
            else tmpAxis.normalize();
            const angle = Math.acos(dot);
            const step = Math.min(angle * (1 - Math.pow(1 - 0.014, dt60)), dt * 0.32);
            camera.position.applyAxisAngle(tmpAxis, step);
        }
    }

    const now = performance.now();
    let posMin = Infinity;
    let posMax = 0;
    let colMin = Infinity;
    let colMax = 0;
    let anyFlagMoved = false;
    let ironMineCount = 0;
    let allMineCount = 0;
    let hotMineVisible = false;

    for (let i = 0; i < TILE_COUNT; i++) {
        const tile = tileStates[i];

        if (tile.pendingAt > 0 && now >= tile.pendingAt) {
            tile.vel += tile.pendingVel;
            tile.pendingAt = 0;
        }

        const elevDiff = tile.targetElev - tile.elev;
        if (Math.abs(elevDiff) > 0.0004 || Math.abs(tile.vel) > 0.0004) {
            if (reduceMotion) {
                tile.elev = tile.targetElev;
                tile.vel = 0;
            } else {
                tile.vel = (tile.vel + elevDiff * 0.16 * dt60) * damp78;
                tile.elev = Math.max(-0.18, tile.elev + tile.vel * dt60);
            }

            const nx = tile.normal.x * tile.elev;
            const ny = tile.normal.y * tile.elev;
            const nz = tile.normal.z * tile.elev;
            const start = tile.vertStart * 3;
            const end = (tile.vertStart + tile.vertCount) * 3;
            for (let k = start; k < end; k += 3) {
                tilePosArr[k] = baseTilePos[k] + nx;
                tilePosArr[k + 1] = baseTilePos[k + 1] + ny;
                tilePosArr[k + 2] = baseTilePos[k + 2] + nz;
            }
            if (start < posMin) posMin = start;
            if (end > posMax) posMax = end;
            if (tile.clue > 0) cluesDirty = true;
            if (tile.flagScale > 0.015) flagsDirty = true;
        }

        if (tile.colorDirty) {
            if (reduceMotion) {
                tile.color.copy(tile.targetColor);
                tile.colorDirty = false;
            } else {
                tile.color.lerp(tile.targetColor, colLerp);
                if (
                    Math.abs(tile.color.r - tile.targetColor.r) < 0.002 &&
                    Math.abs(tile.color.g - tile.targetColor.g) < 0.002 &&
                    Math.abs(tile.color.b - tile.targetColor.b) < 0.002
                ) {
                    tile.color.copy(tile.targetColor);
                    tile.colorDirty = false;
                }
            }
            const r = tile.color.r, g = tile.color.g, b = tile.color.b;
            const start = tile.vertStart * 3;
            const end = (tile.vertStart + tile.vertCount) * 3;
            for (let k = start; k < end; k += 3) {
                tileColArr[k] = r;
                tileColArr[k + 1] = g;
                tileColArr[k + 2] = b;
            }
            if (start < colMin) colMin = start;
            if (end > colMax) colMax = end;
        }

        // Flag scale convergence
        const fDiff = tile.targetFlagScale - tile.flagScale;
        if (Math.abs(fDiff) > 0.002) {
            tile.flagScale = reduceMotion ? tile.targetFlagScale : tile.flagScale + fDiff * flagLerp;
            anyFlagMoved = true;
        } else if (tile.flagScale !== tile.targetFlagScale) {
            tile.flagScale = tile.targetFlagScale;
            anyFlagMoved = true;
        }

        // Instanced 3D Spiked Mines
        if (tile.targetMineScale > 0 || tile.mineScale > 0.015 || Math.abs(tile.mineVel) > 0.001) {
            if (reduceMotion) {
                tile.mineScale = tile.targetMineScale;
                tile.mineVel = 0;
            } else {
                tile.mineVel = (tile.mineVel + (tile.targetMineScale - tile.mineScale) * 0.2 * dt60) * damp72;
                tile.mineScale = Math.max(0, tile.mineScale + tile.mineVel * dt60);
            }

            if (tile.mineScale > 0.015 && allMineCount < MINE_COUNT) {
                const isHit = i === lastHitMineId;
                tmpPos.copy(tile.normal).multiplyScalar(PLANET_RADIUS + tile.elev + MINE_Z_OFF);
                if (reduceMotion) {
                    tmpQuat.copy(tile.quat);
                } else {
                    tmpSpin.setFromAxisAngle(Z_AXIS, simTime * (isHit ? 2.4 : 0.8) + i);
                    tmpQuat.copy(tile.quat).multiply(tmpSpin);
                }
                tmpScale.setScalar(tile.mineScale);
                tmpMat.compose(tmpPos, tmpQuat, tmpScale);

                mineSpikesInst.setMatrixAt(allMineCount, tmpMat);
                mineRingInst.setMatrixAt(allMineCount, tmpMat);
                allMineCount++;

                if (isHit) {
                    hotMineMesh.position.copy(tmpPos);
                    hotMineMesh.quaternion.copy(tmpQuat);
                    hotMineMesh.scale.copy(tmpScale);
                    hotMineVisible = true;
                } else {
                    mineBodyInst.setMatrixAt(ironMineCount, tmpMat);
                    ironMineCount++;
                }
            }
        }
    }

    if (posMax > posMin) {
        tilePosAttr.clearUpdateRanges();
        tilePosAttr.addUpdateRange(posMin, posMax - posMin);
        tilePosAttr.needsUpdate = true;
    }
    if (colMax > colMin) {
        tileColAttr.clearUpdateRanges();
        tileColAttr.addUpdateRange(colMin, colMax - colMin);
        tileColAttr.needsUpdate = true;
    }

    // Upload flag matrices ONLY when flags scale or their underlying tiles move
    if (flagsDirty || anyFlagMoved) {
        let flagCount = 0;
        for (let i = 0; i < TILE_COUNT; i++) {
            const tile = tileStates[i];
            if (tile.flagScale > 0.015) {
                tmpPos.copy(tile.normal).multiplyScalar(PLANET_RADIUS + tile.elev + FLAG_Z_OFF);
                tmpScale.setScalar(tile.flagScale);
                tmpMat.compose(tmpPos, tile.coneQuat, tmpScale);
                flagConeInst.setMatrixAt(flagCount++, tmpMat);
            }
        }
        flagConeInst.count = flagCount;
        if (flagCount > 0) flagConeInst.instanceMatrix.needsUpdate = true;
        flagsDirty = false;
    }

    mineBodyInst.count = ironMineCount;
    mineSpikesInst.count = allMineCount;
    mineRingInst.count = allMineCount;
    hotMineMesh.visible = hotMineVisible;
    if (allMineCount > 0) {
        mineSpikesInst.instanceMatrix.needsUpdate = true;
        mineRingInst.instanceMatrix.needsUpdate = true;
        if (ironMineCount > 0) mineBodyInst.instanceMatrix.needsUpdate = true;
        mineGlowRingMat.emissiveIntensity = reduceMotion ? 1.1 : 1.0 + Math.sin(simTime * 5) * 0.45;
    }

    if (cluesDirty) {
        clueCounts.fill(0);
        tmpScale.set(1, 1, 1);
        for (let i = 0; i < TILE_COUNT; i++) {
            const tile = tileStates[i];
            const d = tile.clue;
            if (d >= 1 && d <= 6) {
                tmpPos.copy(tile.normal).multiplyScalar(PLANET_RADIUS + tile.elev + DECAL_Z_OFF);
                tmpMat.compose(tmpPos, tile.quat, tmpScale);
                clueInstMeshes[d].setMatrixAt(clueCounts[d]++, tmpMat);
            }
        }
        for (let d = 1; d <= 6; d++) {
            clueInstMeshes[d].count = clueCounts[d];
            if (clueCounts[d] > 0) clueInstMeshes[d].instanceMatrix.needsUpdate = true;
        }
        cluesDirty = false;
    }

    // 15s inactivity countdown -> auto-start AUTO (paused under reduced-motion or finished Manual game)
    if (!autoMode) {
        const paused = reduceMotion || userInteracting || game.status === 'won' || game.status === 'lost';
        if (paused) lastActivityAt = now;
        const idleProgress = paused ? 0 : Math.min(1, Math.max(0, (now - lastActivityAt) / IDLE_AUTO_MS));
        const dashStr = (IDLE_RING_CIRC * (1 - idleProgress)).toFixed(1);
        if (dashStr !== lastDashStr) {
            lastDashStr = dashStr;
            idleFillEl.style.strokeDashoffset = dashStr;
        }
        if (idleProgress >= 1) {
            setAutoMode(true);
        }
    }

    inAnimate = true;
    controls.update();
    inAnimate = false;
    renderer.render(scene, camera);
}

function startLoop() {
    requestRender();
}

function stopLoop() {
    if (!rafId) return;
    cancelAnimationFrame(rafId);
    rafId = 0;
}

document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        stopLoop();
        syncSolverTimer();
    } else {
        markUserActivity();
        startLoop();
        syncSolverTimer();
    }
});

canvas.addEventListener('webglcontextlost', evt => {
    evt.preventDefault();
    contextLost = true;
    stopLoop();
    syncSolverTimer();
});
canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false;
    markUserActivity();
    rebuildEnvironment();
    startLoop();
    syncSolverTimer();
});

fitCameraToViewport();
refreshAllVisuals();
startLoop();

window.addEventListener('resize', () => {
    if (window.innerWidth < 1 || window.innerHeight < 1) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < MOBILE_BP ? 1.75 : 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    fitCameraToViewport();
    requestRender();
});
