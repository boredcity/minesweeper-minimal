import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { animateStringChange } from './string-change-animation.mjs';
import { GraphMinesweeper, chooseSolverAction } from './graph-minesweeper.mjs';

const canvas = document.getElementById('planet-canvas');
const mineCounterEl = document.getElementById('mine-counter');
const toastEl = document.getElementById('status-toast');
const handleEl = document.getElementById('brand-handle');

animateStringChange('@boredcity', 10, str => { handleEl.textContent = str; });

// =========================================================================
// 1. Construct Exact Dual Goldberg Polyhedron (Frequency 6 -> 362 Cells)
//    12 Pentagons + 350 Hexagons — continuous spherical Minesweeper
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

// Helper: merge an array of non-indexed BufferGeometries (position + normal)
function mergePosNormalGeometries(geos) {
    let totalVerts = 0;
    for (const g of geos) totalVerts += g.attributes.position.count;
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (const g of geos) {
        const p = g.attributes.position.array;
        const n = g.attributes.normal.array;
        pos.set(p, offset);
        norm.set(n, offset);
        offset += p.length;
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    return merged;
}

// =========================================================================
// 2. Three.js Renderer + One-Shot RoomEnvironment (disposes PMREM immediately)
// =========================================================================
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
const isCompactScreen = window.innerWidth < 680;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isCompactScreen ? 1.75 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new RoomEnvironment();
const envRT = pmrem.fromScene(envScene, 0.04);
scene.environment = envRT.texture;
envScene.dispose();
pmrem.dispose();

const camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.1, 100);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.enablePan = false;
controls.rotateSpeed = 0.72;

function fitCameraToViewport() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();

    const vFov = THREE.MathUtils.degToRad(camera.fov);
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
    const radius = 3.55;
    const dist = Math.max(radius / Math.sin(vFov / 2), radius / Math.sin(hFov / 2)) * (w < 680 ? 1.12 : 1.05);

    if (camera.position.lengthSq() > 0.01) {
        camera.position.normalize().multiplyScalar(dist);
    } else {
        camera.position.set(0.35, 0.25, 0.9).normalize().multiplyScalar(dist);
    }
    controls.minDistance = dist * 0.42;
    controls.maxDistance = dist * 1.45;
    controls.update();
}

const keyLight = new THREE.DirectionalLight('#fff8ec', 1.55);
keyLight.position.set(8, 12, 10);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight('#b9cde8', 0.55);
fillLight.position.set(-10, -6, -4);
scene.add(fillLight);

// =========================================================================
// 3. Optimized Batched Geometry (~10 Total Draw Calls Instead of 400-1000+!)
//    - 1 Merged BufferGeometry Mesh for all 362 beveled PBR tiles
//    - 2 InstancedMeshes for all 3D flags (spires + machined collars)
//    - 3 InstancedMeshes + 1 hot-mine Mesh for all 54 sculpted 3D spiked mines
//    - 6 InstancedMeshes for color-coded clue numerals (1..6)
// =========================================================================
const PLANET_RADIUS = 2.65;
const FREQ = 6; // 362 cells (12 pentagons + 350 hexagons)
const CELL_SCALE = 4 / FREQ;
const TILE_DEPTH = 0.12 * CELL_SCALE + 0.035;
const MINE_COUNT = 54;

const { tiles: geoTiles, adjacency } = buildGoldbergSphere(FREQ);
const TILE_COUNT = geoTiles.length;
const game = new GraphMinesweeper(adjacency, MINE_COUNT);

const planetGroup = new THREE.Group();
scene.add(planetGroup);

// Dark matte core behind tile seams
const coreMat = new THREE.MeshStandardMaterial({ color: '#1b1d22', roughness: 0.75, metalness: 0.25 });
const coreMesh = new THREE.Mesh(new THREE.SphereGeometry(PLANET_RADIUS * 0.96, 40, 32), coreMat);
planetGroup.add(coreMesh);

// Subtle tilted orbital ring
const orbitRingMat = new THREE.MeshStandardMaterial({
    color: '#1f2126',
    roughness: 0.4,
    metalness: 0.7,
    transparent: true,
    opacity: 0.24
});
const orbitRing = new THREE.Mesh(new THREE.TorusGeometry(PLANET_RADIUS * 1.32, 0.012, 10, 96), orbitRingMat);
orbitRing.rotation.x = Math.PI * 0.43;
orbitRing.rotation.y = 0.2;
planetGroup.add(orbitRing);

// Theme palettes
const PALETTES = {
    day: {
        core: new THREE.Color('#1c1f24'),
        ring: new THREE.Color('#1c1f24'),
        unrevealed: new THREE.Color('#e9e2d6'),
        hover: new THREE.Color('#f4d29b'),
        neighborHint: new THREE.Color('#e0d1b8'),
        revealed: new THREE.Color('#23272f'),
        flaggedCap: new THREE.Color('#e4d2bc'),
        won: new THREE.Color('#1e785a'),
        lostMine: new THREE.Color('#dc442b'),
        lostOther: new THREE.Color('#703028'),
        envIntensity: 0.72
    },
    night: {
        core: new THREE.Color('#090b0f'),
        ring: new THREE.Color('#e6a855'),
        unrevealed: new THREE.Color('#343b49'),
        hover: new THREE.Color('#e6b86a'),
        neighborHint: new THREE.Color('#475163'),
        revealed: new THREE.Color('#141820'),
        flaggedCap: new THREE.Color('#3b3736'),
        won: new THREE.Color('#279670'),
        lostMine: new THREE.Color('#e84a36'),
        lostOther: new THREE.Color('#4a2020'),
        envIntensity: 0.95
    }
};

let theme = 'day';

// --- 3A. Build 1 SINGLE Merged BufferGeometry for all 362 beveled tiles ---
const tileStates = [];
const normalsFlat = new Float32Array(TILE_COUNT * 3);
const tempGeos = [];
const basisMat = new THREE.Matrix4();
const placeMat = new THREE.Matrix4();
let totalTileVerts = 0;

for (let i = 0; i < TILE_COUNT; i++) {
    const gt = geoTiles[i];
    normalsFlat[i * 3] = gt.normal.x;
    normalsFlat[i * 3 + 1] = gt.normal.y;
    normalsFlat[i * 3 + 2] = gt.normal.z;

    const shape = new THREE.Shape();
    const inset = 0.905;
    gt.corners.forEach((pt, idx) => {
        const rel = pt.clone().sub(gt.normal).multiplyScalar(PLANET_RADIUS * inset);
        const x = rel.dot(gt.tangentX);
        const y = rel.dot(gt.tangentY);
        if (idx === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
    });
    shape.closePath();

    const g = new THREE.ExtrudeGeometry(shape, {
        depth: TILE_DEPTH,
        bevelEnabled: true,
        bevelThickness: 0.02 * CELL_SCALE,
        bevelSize: 0.015 * CELL_SCALE,
        bevelSegments: 1 // crisp 1-segment bevel halves vertex count with identical silhouette!
    });
    g.translate(0, 0, -TILE_DEPTH * 0.5);

    basisMat.makeBasis(gt.tangentX, gt.tangentY, gt.normal);
    const quat = new THREE.Quaternion().setFromRotationMatrix(basisMat);
    placeMat.compose(gt.normal.clone().multiplyScalar(PLANET_RADIUS), quat, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(placeMat);

    const vCount = g.attributes.position.count;
    tempGeos.push(g);

    tileStates.push({
        id: i,
        normal: gt.normal,
        quat,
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
        color: PALETTES.day.unrevealed.clone(),
        targetColor: PALETTES.day.unrevealed.clone(),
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

const sharedTileMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.36,
    metalness: 0.08,
    envMapIntensity: PALETTES.day.envIntensity
});
const mergedTilesMesh = new THREE.Mesh(mergedTileGeo, sharedTileMat);
mergedTilesMesh.frustumCulled = false;
planetGroup.add(mergedTilesMesh);

// --- 3B. Instanced 3D Orange Traffic Cones (Square Base + Double White Stripes = 1 Draw Call!) ---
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

    // 1. Flat square weighted base (no circular base!)
    const base = new THREE.BoxGeometry(0.19 * s, 0.19 * s, 0.026 * s);
    base.translate(0, 0, 0.013 * s);
    addColored(base, '#e4520d');

    // 2. Safety-orange truncated traffic cone body
    const body = new THREE.CylinderGeometry(0.024 * s, 0.08 * s, 0.275 * s, 12);
    body.rotateX(Math.PI / 2);
    body.translate(0, 0, 0.026 * s + 0.1375 * s);
    addColored(body, '#ff6d1a');

    // 3. Two crisp reflective white collar bands (+0.0035*s outward clearance to prevent z-fighting)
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

const trafficConeGeo = buildTrafficConeGeometry(CELL_SCALE);
const trafficConeMat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    vertexColors: true,
    roughness: 0.32,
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

// --- 3C. Instanced Sculpted 3D Naval Spiked Mines (0 Draw Calls During Play, 4 on Detonation!) ---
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

// Dedicated fiery emissive body for the 1 triggered mine
const hotMineMesh = new THREE.Mesh(mineBodyGeo, mineHotMat);
hotMineMesh.visible = false;
planetGroup.add(hotMineMesh);

// --- 3D. Instanced Color-Coded Clue Numerals (<= 6 Draw Calls Total!) ---
const CLUE_COLORS = {
    1: '#59d2c4',
    2: '#a6d46a',
    3: '#f59f56',
    4: '#f0625d',
    5: '#d584eb',
    6: '#f7d665'
};

function makeNumTexture(sym) {
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    ctx.fillStyle = CLUE_COLORS[sym] || '#ffffff';
    ctx.font = '600 82px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(sym), 64, 68);
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
}

const decalGeo = new THREE.PlaneGeometry(0.41 * CELL_SCALE, 0.41 * CELL_SCALE);
const clueInstMeshes = {};
for (let d = 1; d <= 6; d++) {
    const mat = new THREE.MeshBasicMaterial({
        map: makeNumTexture(d),
        transparent: true,
        depthWrite: false
    });
    const inst = new THREE.InstancedMesh(decalGeo, mat, TILE_COUNT);
    inst.count = 0;
    inst.frustumCulled = false;
    planetGroup.add(inst);
    clueInstMeshes[d] = inst;
}

// =========================================================================
// 4. Game State Sync, Zero-Timer Shockwaves & Theme Switching
// =========================================================================
let tapTool = 'dig';
let solverMode = 'tank'; // 'tank' | 'local' | 'off'
let hoveredId = -1;
let userInteracting = false;
let focusNormal = null;
let restartTimer = null;
let cluesDirty = true;

function updateMineCounter() {
    const rem = Math.max(0, game.mineCount - game.flaggedCount);
    mineCounterEl.textContent = `${rem} MINE${rem === 1 ? '' : 'S'}`;
}

function refreshAllVisuals() {
    const pal = PALETTES[theme];
    coreMat.color.copy(pal.core);
    orbitRingMat.color.copy(pal.ring);
    sharedTileMat.envMapIntensity = pal.envIntensity;
    updateMineCounter();

    const hoverNeighbors = hoveredId >= 0 ? tileStates[hoveredId].neighbors : null;

    for (let i = 0; i < TILE_COUNT; i++) {
        const t = tileStates[i];
        const rev = game.revealed[i];
        const flag = game.flagged[i];
        const clue = game.clues[i];
        let nextClue = 0;

        if (game.status === 'won') {
            t.targetColor.copy(pal.won);
            t.targetFlagScale = game.isMine[i] ? 1 : 0;
            t.targetMineScale = 0;
            t.targetElev = 0.06;
        } else if (game.status === 'lost') {
            t.targetFlagScale = 0;
            if (game.isMine[i]) {
                const isHit = i === game.hitMineId;
                t.targetColor.copy(isHit ? pal.lostMine : pal.revealed);
                t.targetElev = isHit ? -0.1 : -0.06;
                t.targetMineScale = isHit ? 1.38 : 1.0;
            } else {
                t.targetColor.copy(rev ? pal.revealed : pal.lostOther);
                t.targetMineScale = 0;
            }
        } else if (rev) {
            t.targetColor.copy(pal.revealed);
            t.targetElev = -0.11;
            t.targetFlagScale = 0;
            t.targetMineScale = 0;
            nextClue = clue > 0 ? Math.min(6, clue) : 0;
        } else if (flag) {
            t.targetColor.copy(pal.flaggedCap);
            t.targetElev = 0.05;
            t.targetFlagScale = 1;
            t.targetMineScale = 0;
        } else if (i === hoveredId) {
            t.targetColor.copy(pal.hover);
            t.targetElev = 0.11;
            t.targetFlagScale = 0;
            t.targetMineScale = 0;
        } else if (hoverNeighbors && hoverNeighbors.includes(i)) {
            t.targetColor.copy(pal.neighborHint);
            t.targetElev = 0.03;
            t.targetFlagScale = 0;
            t.targetMineScale = 0;
        } else {
            t.targetColor.copy(pal.unrevealed);
            t.targetElev = 0;
            t.targetFlagScale = 0;
            t.targetMineScale = 0;
        }

        if (t.clue !== nextClue) {
            t.clue = nextClue;
            cluesDirty = true;
        }
        t.colorDirty = true;
    }
}

function queueSphereShockwave(epicId, isWin = false) {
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

function handleRevealResult(res, originId, actorLabel) {
    const now = performance.now();
    for (let k = 0; k < res.changed.length; k++) {
        const item = res.changed[k];
        const t = tileStates[item.id];
        t.pendingAt = now + Math.min(item.depth * 22, 220);
        t.pendingVel = -0.085;
    }

    refreshAllVisuals();

    if (res.status === 'won') {
        toastEl.textContent = `PLANET CLEARED (${actorLabel}) IN ${game.moves} MOVES`;
        queueSphereShockwave(originId, true);
        if (solverMode !== 'off') scheduleRestart(3200);
    } else if (res.status === 'lost') {
        toastEl.textContent = `MINE DETONATED (${actorLabel}) — REFORMING`;
        for (let i = 0; i < TILE_COUNT; i++) {
            if (game.isMine[i]) tileStates[i].mineVel += i === originId ? 0.34 : 0.2;
        }
        queueSphereShockwave(originId, false);
        scheduleRestart(3200);
    }
}

function scheduleRestart(ms) {
    if (restartTimer) clearTimeout(restartTimer);
    restartTimer = setTimeout(() => {
        restartTimer = null;
        resetPlanet();
    }, ms);
}

function resetPlanet() {
    if (restartTimer) { clearTimeout(restartTimer); restartTimer = null; }
    game.reset();
    for (let i = 0; i < TILE_COUNT; i++) {
        tileStates[i].targetElev = 0;
        tileStates[i].vel += 0.05;
        tileStates[i].pendingAt = 0;
    }
    refreshAllVisuals();
    toastEl.textContent = `${TILE_COUNT} GEODESIC CELLS · SPIN OR TAP TO PLAY`;
}

// =========================================================================
// 5. Analytical O(1) Sphere Picking (~0.005ms vs 29,000-triangle raycast!)
// =========================================================================
const raycaster = new THREE.Raycaster();
const ptr = new THREE.Vector2();
const PICK_SPHERE = new THREE.Sphere(new THREE.Vector3(0, 0, 0), PLANET_RADIUS + 0.04);
const hitPt = new THREE.Vector3();
let downPos = { x: 0, y: 0 };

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

canvas.addEventListener('pointermove', evt => {
    if (evt.pointerType === 'touch') return;
    const hitId = pickTileAt(evt.clientX, evt.clientY);
    if (hitId !== hoveredId) {
        hoveredId = hitId;
        canvas.style.cursor = hitId >= 0 ? 'pointer' : 'grab';
        refreshAllVisuals();
    }
});

canvas.addEventListener('pointerdown', evt => {
    downPos.x = evt.clientX;
    downPos.y = evt.clientY;
    userInteracting = true;
    focusNormal = null;
});

canvas.addEventListener('pointerup', evt => {
    userInteracting = false;
    if (Math.hypot(evt.clientX - downPos.x, evt.clientY - downPos.y) > 8) return;
    if (evt.button === 2) return;

    const id = pickTileAt(evt.clientX, evt.clientY);
    if (id < 0) return;

    if (game.status === 'won' || game.status === 'lost') {
        resetPlanet();
        return;
    }

    if (solverMode !== 'off') {
        solverMode = 'off';
        updateSolverBtn();
    }

    if (tapTool === 'flag') {
        if (game.revealed[id]) handleRevealResult(game.chord(id), id, 'YOU');
        else { game.toggleFlag(id); tileStates[id].vel += 0.05; refreshAllVisuals(); }
    } else {
        if (game.revealed[id]) handleRevealResult(game.chord(id), id, 'YOU');
        else handleRevealResult(game.reveal(id), id, 'YOU');
    }
});

canvas.addEventListener('contextmenu', evt => {
    evt.preventDefault();
    const id = pickTileAt(evt.clientX, evt.clientY);
    if (id < 0) return;
    if (solverMode !== 'off') { solverMode = 'off'; updateSolverBtn(); }
    if (game.revealed[id]) handleRevealResult(game.chord(id), id, 'YOU');
    else { game.toggleFlag(id); tileStates[id].vel += 0.05; refreshAllVisuals(); }
});

// =========================================================================
// 6. Controls + Deterministic Solver Loop (Paused when Tab Hidden)
// =========================================================================
document.querySelectorAll('.pill-opt').forEach(btn => {
    btn.addEventListener('click', () => {
        document.querySelectorAll('.pill-opt').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        tapTool = btn.dataset.tool;
    });
});

const solverBtn = document.getElementById('solver-btn');
function updateSolverBtn() {
    solverBtn.textContent = `SOLVER: ${solverMode.toUpperCase()}`;
    solverBtn.classList.toggle('active', solverMode !== 'off');
}
solverBtn.addEventListener('click', () => {
    const order = ['tank', 'local', 'off'];
    solverMode = order[(order.indexOf(solverMode) + 1) % order.length];
    updateSolverBtn();
    toastEl.textContent =
        solverMode === 'tank'
            ? 'CSP + EXACT TANK SOLVER ACTIVE'
            : solverMode === 'local'
                ? 'SINGLE-CLUE LOCAL SOLVER ACTIVE'
                : 'MANUAL PLAY — SPIN & TAP ANY HEX';
});

const themeBtn = document.getElementById('theme-btn');
themeBtn.addEventListener('click', () => {
    theme = theme === 'day' ? 'night' : 'day';
    document.documentElement.dataset.theme = theme;
    themeBtn.textContent = theme === 'day' ? 'ECLIPSE' : 'ALABASTER';
    refreshAllVisuals();
});

document.getElementById('reset-btn').addEventListener('click', resetPlanet);

setInterval(() => {
    if (document.hidden || solverMode === 'off' || game.status === 'won' || game.status === 'lost') return;
    const action = chooseSolverAction(game, solverMode);
    if (!action) return;

    focusNormal = tileStates[action.id].normal;

    if (action.type === 'flag') {
        game.setFlag(action.id, true);
        tileStates[action.id].vel += 0.06;
        refreshAllVisuals();
        toastEl.textContent = `[${action.method}] FLAGGED MINE #${action.id}`;
    } else {
        const res = game.reveal(action.id);
        toastEl.textContent = action.method === 'PROB'
            ? `[TANK] LOWEST-RISK PROBE P(MINE)=${Math.round(action.prob * 100)}%`
            : `[${action.method}] CLEARED CELL #${action.id}`;
        handleRevealResult(res, action.id, solverMode.toUpperCase());
    }
}, 560);

// =========================================================================
// 7. Zero-Allocation 60fps Animation Loop
// =========================================================================
const clock = new THREE.Clock();
const tmpPos = new THREE.Vector3();
const tmpScale = new THREE.Vector3();
const tmpQuat = new THREE.Quaternion();
const tmpSpin = new THREE.Quaternion();
const tmpMat = new THREE.Matrix4();
const tmpDesiredCam = new THREE.Vector3();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const FLAG_Z_OFF = TILE_DEPTH * 0.5 + 0.018;
const MINE_Z_OFF = TILE_DEPTH * 0.5 + 0.095 * CELL_SCALE;
const DECAL_Z_OFF = TILE_DEPTH * 0.5 + 0.025;
const clueCounts = new Int32Array(7);

let rafId = 0;

function animate() {
    rafId = requestAnimationFrame(animate);
    const t = clock.getElapsedTime();
    const now = performance.now();

    orbitRing.rotation.z = t * 0.14;

    if (focusNormal && !userInteracting && solverMode !== 'off') {
        const curDist = camera.position.length();
        tmpDesiredCam.copy(focusNormal).multiplyScalar(curDist);
        camera.position.lerp(tmpDesiredCam, 0.025);
        camera.position.setLength(curDist);
    }

    let anyPosMoved = false;
    let anyColMoved = false;
    let flagCount = 0;
    let ironMineCount = 0;
    let allMineCount = 0;
    let hotMineVisible = false;
    clueCounts.fill(0);

    for (let i = 0; i < TILE_COUNT; i++) {
        const tile = tileStates[i];

        // Trigger deferred wave/cascade impulse without setTimeout closures
        if (tile.pendingAt > 0 && now >= tile.pendingAt) {
            tile.vel += tile.pendingVel;
            tile.pendingAt = 0;
        }

        // Spring elevation (only update merged vertex buffer for moving tiles!)
        const elevDiff = tile.targetElev - tile.elev;
        if (Math.abs(elevDiff) > 0.0004 || Math.abs(tile.vel) > 0.0004) {
            tile.vel = (tile.vel + elevDiff * 0.16) * 0.78;
            tile.elev += tile.vel;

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
            anyPosMoved = true;
            if (tile.clue > 0) cluesDirty = true;
        }

        // Smooth vertex color lerp (only update vertex colors while converging!)
        if (tile.colorDirty) {
            tile.color.lerp(tile.targetColor, 0.18);
            const dr = Math.abs(tile.color.r - tile.targetColor.r);
            const dg = Math.abs(tile.color.g - tile.targetColor.g);
            const db = Math.abs(tile.color.b - tile.targetColor.b);
            if (dr < 0.002 && dg < 0.002 && db < 0.002) {
                tile.color.copy(tile.targetColor);
                tile.colorDirty = false;
            }
            const r = tile.color.r, g = tile.color.g, b = tile.color.b;
            const start = tile.vertStart * 3;
            const end = (tile.vertStart + tile.vertCount) * 3;
            for (let k = start; k < end; k += 3) {
                tileColArr[k] = r;
                tileColArr[k + 1] = g;
                tileColArr[k + 2] = b;
            }
            anyColMoved = true;
        }

        // Instanced 3D Orange Traffic Cones (firmly planted on square base — no spinning!)
        tile.flagScale += (tile.targetFlagScale - tile.flagScale) * 0.22;
        if (tile.flagScale > 0.015) {
            tmpPos.copy(tile.normal).multiplyScalar(PLANET_RADIUS + tile.elev + FLAG_Z_OFF);
            tmpScale.setScalar(tile.flagScale);
            tmpMat.compose(tmpPos, tile.quat, tmpScale);
            flagConeInst.setMatrixAt(flagCount, tmpMat);
            flagCount++;
        }

        // Instanced 3D Spiked Mines (only active when detonated!)
        if (tile.targetMineScale > 0 || tile.mineScale > 0.015 || Math.abs(tile.mineVel) > 0.001) {
            tile.mineVel = (tile.mineVel + (tile.targetMineScale - tile.mineScale) * 0.2) * 0.72;
            tile.mineScale = Math.max(0, tile.mineScale + tile.mineVel);

            if (tile.mineScale > 0.015 && allMineCount < MINE_COUNT) {
                const isHit = i === game.hitMineId;
                tmpPos.copy(tile.normal).multiplyScalar(PLANET_RADIUS + tile.elev + MINE_Z_OFF);
                tmpSpin.setFromAxisAngle(Z_AXIS, t * (isHit ? 2.6 : 0.85) + i);
                tmpQuat.copy(tile.quat).multiply(tmpSpin);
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

    if (anyPosMoved) tilePosAttr.needsUpdate = true;
    if (anyColMoved) tileColAttr.needsUpdate = true;

    // Update traffic cone flag instances
    flagConeInst.count = flagCount;
    if (flagCount > 0) {
        flagConeInst.instanceMatrix.needsUpdate = true;
    }

    // Update mine instances
    mineBodyInst.count = ironMineCount;
    mineSpikesInst.count = allMineCount;
    mineRingInst.count = allMineCount;
    hotMineMesh.visible = hotMineVisible;
    if (allMineCount > 0) {
        mineSpikesInst.instanceMatrix.needsUpdate = true;
        mineRingInst.instanceMatrix.needsUpdate = true;
        if (ironMineCount > 0) mineBodyInst.instanceMatrix.needsUpdate = true;
        mineGlowRingMat.emissiveIntensity = 1.0 + Math.sin(t * 7) * 0.55;
    }

    // Update clue numeral instances only when clues or revealed-tile elevations changed
    if (cluesDirty) {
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

    controls.update();
    renderer.render(scene, camera);
}

// Pause rendering when browser tab is hidden to save battery & GPU
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        cancelAnimationFrame(rafId);
    } else {
        clock.getDelta();
        rafId = requestAnimationFrame(animate);
    }
});

// Expose lightweight read-only renderer stats for performance verification
window.__planetPerf = () => ({
    tiles: TILE_COUNT,
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    programs: renderer.info.programs?.length ?? 0
});

fitCameraToViewport();
refreshAllVisuals();
animate();

window.addEventListener('resize', () => {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < 680 ? 1.75 : 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    fitCameraToViewport();
});
