// Generalized Graph Minesweeper Engine + Deterministic CSP & Exact Frontier Probability Solver
// Works identically on spherical geodesic hex/pentagon meshes AND 2D/3D grids.

export const CONTACT = {
    name: 'Georgii Perepechko',
    handle: '@boredcity',
    linkedin: 'https://www.linkedin.com/in/georgii-perepechko/',
    email: 'georgiiperepechko@gmail.com'
};

export function buildGridAdjacency(rows, cols) {
    const n = rows * cols;
    const adj = Array.from({ length: n }, () => []);
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const id = r * cols + c;
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    if (dr === 0 && dc === 0) continue;
                    const nr = r + dr;
                    const nc = c + dc;
                    if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
                        adj[id].push(nr * cols + nc);
                    }
                }
            }
        }
    }
    return adj;
}

export class GraphMinesweeper {
    constructor(adjacency, mineCount) {
        this.adj = adjacency;
        this.size = adjacency.length;
        this.mineCount = Math.max(1, Math.min(mineCount, Math.max(1, this.size - 2)));
        this.reset();
    }

    reset() {
        this.isMine = new Uint8Array(this.size);
        this.clues = new Int8Array(this.size);
        this.revealed = new Uint8Array(this.size);
        this.flagged = new Uint8Array(this.size);
        this.revealedCount = 0;
        this.flaggedCount = 0;
        this.started = false;
        this.status = 'idle'; // 'idle' | 'playing' | 'won' | 'lost'
        this.moves = 0;
        this.hitMineId = -1;
    }

    placeMines(safeId) {
        const safeZone = new Set([safeId]);
        const neigh = this.adj[safeId];
        if (this.size - (neigh.length + 1) >= this.mineCount + 4) {
            for (const nb of neigh) safeZone.add(nb);
        }

        const pool = [];
        for (let i = 0; i < this.size; i++) {
            if (!safeZone.has(i)) pool.push(i);
        }
        for (let i = pool.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [pool[i], pool[j]] = [pool[j], pool[i]];
        }

        for (let k = 0; k < this.mineCount && k < pool.length; k++) {
            const m = pool[k];
            this.isMine[m] = 1;
            for (const nb of this.adj[m]) {
                this.clues[nb]++;
            }
        }

        this.started = true;
        this.status = 'playing';
    }

    reveal(id) {
        if (id < 0 || id >= this.size) return { changed: [], status: this.status, hitMine: false };
        if (this.status === 'won' || this.status === 'lost') return { changed: [], status: this.status, hitMine: false };
        if (this.revealed[id] || this.flagged[id]) return { changed: [], status: this.status, hitMine: false };

        if (!this.started) this.placeMines(id);
        this.moves++;

        if (this.isMine[id]) {
            this.revealed[id] = 1;
            this.status = 'lost';
            this.hitMineId = id;
            return { changed: [{ id, clue: -1, depth: 0 }], status: 'lost', hitMine: true };
        }

        const changed = [];
        const queue = [{ id, depth: 0 }];
        const seen = new Uint8Array(this.size);
        seen[id] = 1;

        while (queue.length > 0) {
            const cur = queue.shift();
            if (this.revealed[cur.id] || this.flagged[cur.id]) continue;
            this.revealed[cur.id] = 1;
            this.revealedCount++;
            const clue = this.clues[cur.id];
            changed.push({ id: cur.id, clue, depth: cur.depth });

            if (clue === 0) {
                for (const nb of this.adj[cur.id]) {
                    if (!seen[nb] && !this.revealed[nb] && !this.flagged[nb]) {
                        seen[nb] = 1;
                        queue.push({ id: nb, depth: cur.depth + 1 });
                    }
                }
            }
        }

        if (this.revealedCount === this.size - this.mineCount) {
            this.status = 'won';
            for (let i = 0; i < this.size; i++) {
                if (this.isMine[i] && !this.flagged[i]) {
                    this.flagged[i] = 1;
                    this.flaggedCount++;
                }
            }
        }

        return { changed, status: this.status, hitMine: false };
    }

    setFlag(id, val) {
        if (id < 0 || id >= this.size || this.revealed[id]) return false;
        if (this.status === 'won' || this.status === 'lost') return false;
        const b = val ? 1 : 0;
        if (this.flagged[id] === b) return false;
        this.flagged[id] = b;
        this.flaggedCount += b ? 1 : -1;
        return true;
    }

    toggleFlag(id) {
        if (id < 0 || id >= this.size || this.revealed[id]) return null;
        if (this.status === 'won' || this.status === 'lost') return null;
        const next = !this.flagged[id];
        this.setFlag(id, next);
        return next;
    }

    chord(id) {
        if (id < 0 || id >= this.size || !this.revealed[id]) {
            return { changed: [], status: this.status, hitMine: false };
        }
        const clue = this.clues[id];
        if (clue <= 0) return { changed: [], status: this.status, hitMine: false };
        let f = 0;
        for (const nb of this.adj[id]) {
            if (this.flagged[nb]) f++;
        }
        if (f !== clue) return { changed: [], status: this.status, hitMine: false };
        const allChanged = [];
        let hitMine = false;
        for (const nb of this.adj[id]) {
            if (!this.revealed[nb] && !this.flagged[nb]) {
                const res = this.reveal(nb);
                allChanged.push(...res.changed);
                if (res.hitMine) {
                    hitMine = true;
                    break;
                }
            }
        }
        return { changed: allChanged, status: this.status, hitMine };
    }
}

/**
 * Honest non-cheating deterministic + subset CSP + exact frontier Tank solver.
 * Inspects ONLY revealed clues and current flags.
 */
export function analyzeGraph(game) {
    const certainMines = new Map(); // id -> { id, source, method }
    const certainSafe = new Map();
    const cspMines = new Map();
    const cspSafe = new Map();
    const constraints = [];
    const frontier = new Set();

    for (let i = 0; i < game.size; i++) {
        if (!game.revealed[i]) continue;
        const clue = game.clues[i];
        if (clue <= 0) continue;

        let flagged = 0;
        const unknown = [];
        for (const nb of game.adj[i]) {
            if (game.flagged[nb]) flagged++;
            else if (!game.revealed[nb]) unknown.push(nb);
        }
        if (unknown.length === 0) continue;

        const rem = clue - flagged;
        if (rem === 0) {
            for (const u of unknown) {
                if (!certainSafe.has(u)) certainSafe.set(u, { id: u, source: i, method: 'LOCAL' });
            }
        } else if (rem === unknown.length && rem > 0) {
            for (const u of unknown) {
                if (!certainMines.has(u)) certainMines.set(u, { id: u, source: i, method: 'LOCAL' });
            }
        } else if (rem > 0) {
            const set = new Set(unknown);
            for (const u of set) frontier.add(u);
            constraints.push({ source: i, rem, cells: set });
        }
    }

    // Coupled Subset CSP (A ⊂ B)
    for (let i = 0; i < constraints.length; i++) {
        const A = constraints[i];
        for (let j = 0; j < constraints.length; j++) {
            if (i === j) continue;
            const B = constraints[j];
            if (A.cells.size >= B.cells.size) continue;
            let subset = true;
            for (const k of A.cells) {
                if (!B.cells.has(k)) { subset = false; break; }
            }
            if (!subset) continue;

            const diff = [];
            for (const k of B.cells) {
                if (!A.cells.has(k)) diff.push(k);
            }
            const dMines = B.rem - A.rem;
            if (dMines === 0) {
                for (const d of diff) {
                    if (!certainSafe.has(d) && !cspSafe.has(d)) {
                        cspSafe.set(d, { id: d, source: B.source, method: 'CSP' });
                    }
                }
            } else if (dMines === diff.length) {
                for (const d of diff) {
                    if (!certainMines.has(d) && !cspMines.has(d)) {
                        cspMines.set(d, { id: d, source: B.source, method: 'CSP' });
                    }
                }
            }
        }
    }

    // Exact Frontier Probability Enumeration (Tank algorithm) per connected component
    const probs = new Float32Array(game.size).fill(-1);
    for (const k of certainMines.keys()) probs[k] = 1;
    for (const k of cspMines.keys()) probs[k] = 1;
    for (const k of certainSafe.keys()) probs[k] = 0;
    for (const k of cspSafe.keys()) probs[k] = 0;

    const cellToCon = new Map();
    constraints.forEach((c, idx) => {
        for (const k of c.cells) {
            if (!cellToCon.has(k)) cellToCon.set(k, []);
            cellToCon.get(k).push(idx);
        }
    });

    const visited = new Set();
    for (const start of frontier) {
        if (visited.has(start)) continue;
        const compCells = [];
        const compConIdx = new Set();
        const q = [start];
        visited.add(start);
        while (q.length > 0) {
            const cur = q.shift();
            compCells.push(cur);
            for (const ci of cellToCon.get(cur) || []) {
                if (!compConIdx.has(ci)) {
                    compConIdx.add(ci);
                    for (const nk of constraints[ci].cells) {
                        if (!visited.has(nk)) {
                            visited.add(nk);
                            q.push(nk);
                        }
                    }
                }
            }
        }

        const compCons = Array.from(compConIdx).map(idx => constraints[idx]);
        if (compCells.length <= 13) {
            const idxMap = new Map(compCells.map((id, idx) => [id, idx]));
            const fastCons = compCons.map(c => ({
                indices: Array.from(c.cells).map(id => idxMap.get(id)),
                target: c.rem
            }));
            const assign = new Int8Array(compCells.length).fill(-1);
            const hits = new Float64Array(compCells.length);
            let sols = 0;

            const consistent = () => {
                for (let ci = 0; ci < fastCons.length; ci++) {
                    const fc = fastCons[ci];
                    let m = 0, u = 0;
                    for (let k = 0; k < fc.indices.length; k++) {
                        const v = assign[fc.indices[k]];
                        if (v === 1) m++;
                        else if (v === -1) u++;
                    }
                    if (m > fc.target || m + u < fc.target) return false;
                }
                return true;
            };

            const bt = pos => {
                if (sols >= 4096) return;
                if (pos === compCells.length) {
                    sols++;
                    for (let i = 0; i < compCells.length; i++) {
                        if (assign[i] === 1) hits[i]++;
                    }
                    return;
                }
                const fixed = probs[compCells[pos]];
                const opts = fixed === 0 ? [0] : fixed === 1 ? [1] : [0, 1];
                for (const val of opts) {
                    assign[pos] = val;
                    if (consistent()) bt(pos + 1);
                }
                assign[pos] = -1;
            };

            bt(0);

            if (sols > 0) {
                for (let i = 0; i < compCells.length; i++) {
                    const id = compCells[i];
                    const p = hits[i] / sols;
                    if (probs[id] < 0) probs[id] = p;
                    if (p === 0 && !certainSafe.has(id) && !cspSafe.has(id)) {
                        cspSafe.set(id, { id, source: compCons[0].source, method: 'TANK' });
                    } else if (p === 1 && !certainMines.has(id) && !cspMines.has(id)) {
                        cspMines.set(id, { id, source: compCons[0].source, method: 'TANK' });
                    }
                }
                continue;
            }
        }

        // Fast fallback for large components
        const sum = new Map();
        const cnt = new Map();
        for (const c of compCons) {
            const p = Math.max(0, Math.min(1, c.rem / c.cells.size));
            for (const id of c.cells) {
                sum.set(id, (sum.get(id) || 0) + p);
                cnt.set(id, (cnt.get(id) || 0) + 1);
            }
        }
        for (const id of compCells) {
            if (probs[id] < 0) probs[id] = sum.get(id) / cnt.get(id);
        }
    }

    // Baseline density for non-frontier unrevealed cells
    let hiddenCount = 0;
    for (let i = 0; i < game.size; i++) {
        if (!game.revealed[i] && !game.flagged[i]) hiddenCount++;
    }
    const remMines = Math.max(0, game.mineCount - game.flaggedCount);
    const baseProb = hiddenCount > 0 ? Math.min(1, remMines / hiddenCount) : 0;

    let bestGuess = null;
    for (let i = 0; i < game.size; i++) {
        if (game.revealed[i] || game.flagged[i]) {
            probs[i] = game.flagged[i] ? 1 : 0;
            continue;
        }
        if (probs[i] < 0) probs[i] = baseProb;
        const p = probs[i];
        const onF = frontier.has(i);
        if (!bestGuess || p < bestGuess.prob - 0.005 || (Math.abs(p - bestGuess.prob) <= 0.005 && onF && !bestGuess.onF)) {
            bestGuess = { id: i, prob: p, onF };
        }
    }

    return {
        certainMines: Array.from(certainMines.values()),
        certainSafe: Array.from(certainSafe.values()),
        cspMines: Array.from(cspMines.values()),
        cspSafe: Array.from(cspSafe.values()),
        probs,
        bestGuess,
        baseProb
    };
}

/**
 * Pick one next move using a selected deterministic/probabilistic policy:
 * 'tank' (local + subset CSP + exact Tank probability), 'local' (single-clue only), 'random'
 */
export function chooseSolverAction(game, strategy = 'tank') {
    if (game.status === 'won' || game.status === 'lost') return null;

    const hidden = [];
    for (let i = 0; i < game.size; i++) {
        if (!game.revealed[i] && !game.flagged[i]) hidden.push(i);
    }
    if (hidden.length === 0) return null;

    if (!game.started) {
        const pick = hidden[Math.floor(hidden.length / 2)];
        return { type: 'reveal', id: pick, source: -1, method: 'OPEN', prob: 0 };
    }

    if (strategy === 'random') {
        const pick = hidden[Math.floor(Math.random() * hidden.length)];
        return { type: 'reveal', id: pick, source: -1, method: 'RANDOM', prob: 0.25 };
    }

    const a = analyzeGraph(game);
    if (strategy === 'local') {
        if (a.certainMines[0]) return { type: 'flag', ...a.certainMines[0], prob: 1 };
        if (a.certainSafe[0]) return { type: 'reveal', ...a.certainSafe[0], prob: 0 };
        const pick = hidden[Math.floor(Math.random() * hidden.length)];
        return { type: 'reveal', id: pick, source: -1, method: 'GUESS', prob: a.probs[pick] };
    }

    // Full 'tank' strategy: local -> subset CSP -> exact Tank probability
    const m = a.certainMines[0] || a.cspMines[0];
    if (m) return { type: 'flag', ...m, prob: 1 };
    const s = a.certainSafe[0] || a.cspSafe[0];
    if (s) return { type: 'reveal', ...s, prob: 0 };
    if (a.bestGuess) {
        return {
            type: 'reveal',
            id: a.bestGuess.id,
            source: -1,
            method: 'PROB',
            prob: a.bestGuess.prob
        };
    }
    return null;
}
