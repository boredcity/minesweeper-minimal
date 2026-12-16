// Generalized Graph Minesweeper Engine + Deterministic CSP & Exact Frontier Probability Solver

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
        if (this.status === 'won' || this.status === 'lost') {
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
 * Non-cheating deterministic + subset CSP + exact frontier Tank solver.
 * Short-circuits immediately when fast single-clue local deductions exist.
 */
export function chooseSolverAction(game) {
    if (game.status === 'won' || game.status === 'lost') return null;

    const hidden = [];
    const flaggedCells = [];
    for (let i = 0; i < game.size; i++) {
        if (game.flagged[i]) flaggedCells.push(i);
        else if (!game.revealed[i]) hidden.push(i);
    }

    if (!game.started) {
        if (hidden.length > 0) {
            return { type: 'reveal', id: hidden[Math.floor(hidden.length / 2)] };
        }
        return flaggedCells.length > 0
            ? { type: 'unflag', id: flaggedCells[Math.floor(flaggedCells.length / 2)] }
            : null;
    }

    // 1. Fast pass: complete single-clue scan so proven over-flagged contradictions (rem < 0)
    //    always take priority over deductions that might rely on a wrong user flag.
    const constraints = [];
    const frontier = new Set();
    const lockedFlags = new Set();
    const clueAdjacentFlags = new Set();
    let overFlaggedCandidates = null;
    let firstReveal = -1;
    let firstFlag = -1;

    const pickUnflagCandidate = candidates => {
        const unlocked = candidates.filter(id => !lockedFlags.has(id));
        const pool = unlocked.length > 0 ? unlocked : candidates;
        return pool[Math.floor(Math.random() * pool.length)];
    };

    for (let i = 0; i < game.size; i++) {
        if (!game.revealed[i]) continue;
        const clue = game.clues[i];
        if (clue < 0) continue;

        const flaggedNbrs = [];
        const unknown = [];
        for (const nb of game.adj[i]) {
            if (game.flagged[nb]) {
                flaggedNbrs.push(nb);
                clueAdjacentFlags.add(nb);
            } else if (!game.revealed[nb]) {
                unknown.push(nb);
            }
        }

        const rem = clue - flaggedNbrs.length;
        if (rem < 0) {
            if (!overFlaggedCandidates) overFlaggedCandidates = flaggedNbrs;
            continue;
        }
        if (unknown.length === 0) {
            // Every neighbor is revealed or flagged and count matches clue -> these flags are forced
            if (rem === 0) {
                for (const nb of flaggedNbrs) lockedFlags.add(nb);
            }
            continue;
        }

        if (rem === unknown.length && rem > 0) {
            // All flagged + unknown neighbors must be mines -> existing flags here are forced
            for (const nb of flaggedNbrs) lockedFlags.add(nb);
            if (firstFlag < 0) firstFlag = unknown[0];
            continue;
        }
        if (rem === 0) {
            if (firstReveal < 0) firstReveal = unknown[0];
            continue;
        }
        if (rem > 0) {
            const set = new Set(unknown);
            for (const u of set) frontier.add(u);
            constraints.push({ rem, cells: set, clueId: i });
        }
    }

    // Priority 1: honest contradiction recovery before trusting any deduction near wrong flags
    if (overFlaggedCandidates) {
        return { type: 'unflag', id: pickUnflagCandidate(overFlaggedCandidates) };
    }
    // Priority 2 & 3: fast local single-clue deductions (short-circuits before CSP / Tank)
    if (firstReveal >= 0) return { type: 'reveal', id: firstReveal };
    if (firstFlag >= 0) return { type: 'flag', id: firstFlag };

    // If all non-revealed tiles are flagged while still playing, at least one flag is wrong;
    // prefer an interior flag (not touching any revealed clue) to avoid re-flagging loops.
    if (hidden.length === 0) {
        if (flaggedCells.length === 0) return null;
        const interiorFlags = flaggedCells.filter(id => !clueAdjacentFlags.has(id));
        return { type: 'unflag', id: pickUnflagCandidate(interiorFlags.length > 0 ? interiorFlags : flaggedCells) };
    }

    // 2. Coupled Subset CSP (A ⊆ B) + large-frontier contradiction detection
    for (let i = 0; i < constraints.length; i++) {
        const A = constraints[i];
        for (let j = 0; j < constraints.length; j++) {
            if (i === j) continue;
            const B = constraints[j];
            if (A.cells.size > B.cells.size) continue;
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
            if (dMines < 0 || dMines > diff.length) {
                const suspectClue = dMines < 0 ? B.clueId : A.clueId;
                const suspectFlags = game.adj[suspectClue].filter(nb => game.flagged[nb]);
                if (suspectFlags.length > 0) {
                    return { type: 'unflag', id: pickUnflagCandidate(suspectFlags) };
                }
                continue;
            }
            if (dMines === 0 && diff.length > 0) {
                return { type: 'reveal', id: diff[0] };
            }
            if (dMines === diff.length && diff.length > 0) {
                return { type: 'flag', id: diff[0] };
            }
        }
    }

    // 3. Exact Frontier Probability Enumeration (Tank algorithm) per connected component
    const probs = new Float32Array(game.size).fill(-1);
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
        if (compCells.length <= 14) {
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
                if (pos === compCells.length) {
                    sols++;
                    for (let i = 0; i < compCells.length; i++) {
                        if (assign[i] === 1) hits[i]++;
                    }
                    return;
                }
                for (let val = 0; val <= 1; val++) {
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
                    probs[id] = p;
                    if (p === 0) return { type: 'reveal', id };
                    if (p === 1) return { type: 'flag', id };
                }
                continue;
            }

            // Tank proved this component's constraints are mutually inconsistent due to a wrong flag
            const compFlagCandidates = [];
            for (const c of compCons) {
                for (const nb of game.adj[c.clueId]) {
                    if (game.flagged[nb] && !compFlagCandidates.includes(nb)) {
                        compFlagCandidates.push(nb);
                    }
                }
            }
            if (compFlagCandidates.length > 0) {
                return { type: 'unflag', id: pickUnflagCandidate(compFlagCandidates) };
            }
        }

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
            probs[id] = sum.get(id) / cnt.get(id);
        }
    }

    // Estimate interior density excluding frontier expected mines
    let frontierExpectedMines = 0;
    for (const id of frontier) {
        if (probs[id] >= 0) frontierExpectedMines += probs[id];
    }
    const interiorCount = hidden.length - frontier.size;
    const remMines = Math.max(0, game.mineCount - game.flaggedCount);
    const interiorMines = Math.max(0, remMines - frontierExpectedMines);
    const baseProb = interiorCount > 0 ? Math.min(1, interiorMines / interiorCount) : 1;

    let bestId = hidden[0];
    let bestProb = 2;
    let bestOnFrontier = false;

    for (const id of hidden) {
        const p = probs[id] >= 0 ? probs[id] : baseProb;
        const onF = frontier.has(id);
        if (p < bestProb - 0.005 || (Math.abs(p - bestProb) <= 0.005 && onF && !bestOnFrontier)) {
            bestProb = p;
            bestId = id;
            bestOnFrontier = onF;
        }
    }

    return { type: 'reveal', id: bestId };
}
