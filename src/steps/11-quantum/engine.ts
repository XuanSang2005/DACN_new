import { characteristicsOf, cmp, Fnv64 } from './costs.js';
import type { QuantumProblem } from './contract.js';

// Incremental cost vector for restricted-growth search over units (components or must-link blocks).
// Placing unit u in group g adds exactly what the whole-partition formulas in costs.ts would add for
// the pairs, stores, characteristics and groups u touches; unplace reverses it (LIFO only). Every axis only
// grows as units are placed, so the partial vector is a lower bound of any completion.

/** Compressed adjacency: entries of unit u are `items[start[u] .. start[u+1])`. */
interface Csr { start: Int32Array; items: Int32Array; extra: Int32Array }

function csr(lists: number[][], extras?: number[][]): Csr {
  const start = new Int32Array(lists.length + 1);
  lists.forEach((l, i) => { start[i + 1] = start[i]! + l.length; });
  const items = new Int32Array(start[lists.length]!);
  const extra = new Int32Array(start[lists.length]!);
  lists.forEach((l, i) => l.forEach((x, j) => {
    items[start[i]! + j] = x;
    extra[start[i]! + j] = extras?.[i]?.[j] ?? 0;
  }));
  return { start, items, extra };
}

export class Engine {
  readonly m: number;
  readonly units: readonly (readonly string[])[];
  private readonly sync: Csr;
  private readonly async: Csr;
  private readonly storesOf: Csr;
  private readonly traitsOf: Csr;
  private readonly apart: Csr;
  private readonly storeWeight: Int32Array;
  private readonly baseAsync: number;
  private readonly storeCnt: Int32Array;
  private readonly storeDistinct: Int32Array;
  private readonly traitCnt: Int32Array;
  private readonly traitDistinct: Int32Array;
  private readonly groupDistinct: Int32Array;
  readonly group: Int32Array;
  readonly v = [0, 0, 0, 0, 0];
  // canonical-id hashing
  private readonly compsByRank: Int32Array;
  private readonly unitOfComp: Int32Array;
  private readonly quoted: Uint8Array[];
  private readonly ids: readonly string[];

  /**
   * @param units  the units in placement order (each a list of component ids)
   * @param apartPairs  component pairs that may not share a group; enforced by `canPlace`
   */
  constructor(problem: QuantumProblem, units: readonly (readonly string[])[], apartPairs: readonly (readonly [string, string])[]) {
    this.units = units;
    const m = (this.m = units.length);
    const unitOf = new Map<string, number>();
    units.forEach((u, i) => u.forEach((c) => unitOf.set(c, i)));
    this.ids = problem.components.map((c) => c.id);

    const syncW = new Map<string, number>();
    const asyncW = new Map<string, number>();
    let baseAsync = 0;
    for (const e of problem.edges) {
      if (!e.weight || e.mode === 'UNKNOWN') continue;
      const a = unitOf.get(e.source)!;
      const b = unitOf.get(e.target)!;
      if (a === b) {
        if (e.mode === 'ASYNC') baseAsync += e.weight;
        continue;
      }
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      const into = e.mode === 'SYNC' ? syncW : asyncW;
      into.set(key, (into.get(key) ?? 0) + e.weight);
    }
    const adjacency = (weights: Map<string, number>) => {
      const lists: number[][] = units.map(() => []);
      const extras: number[][] = units.map(() => []);
      for (const [key, w] of weights) {
        const [a, b] = key.split(',').map(Number) as [number, number];
        lists[a]!.push(b); extras[a]!.push(w);
        lists[b]!.push(a); extras[b]!.push(w);
      }
      return csr(lists, extras);
    };
    this.sync = adjacency(syncW);
    this.async = adjacency(asyncW);
    this.baseAsync = baseAsync;

    const stores = problem.stores.filter((s) => s.weight > 0);
    this.storeWeight = Int32Array.from(stores.map((s) => s.weight));
    this.storesOf = csr(units.map((_, u) => stores.flatMap((s, i) => (s.members.some((c) => unitOf.get(c) === u) ? [i] : []))));

    // Spread and mix count characteristics, as costs.ts `costDrivers` does.
    const traits = characteristicsOf(problem);
    const names = [...new Set([...traits.values()].flat())].sort(cmp);
    const nameIndex = new Map(names.map((name, i) => [name, i]));
    this.traitsOf = csr(units.map((u) => [...new Set(u.flatMap((c) => traits.get(c)!.map((name) => nameIndex.get(name)!)))]));

    const apart: number[][] = units.map(() => []);
    for (const [a, b] of apartPairs) {
      const ua = unitOf.get(a)!;
      const ub = unitOf.get(b)!;
      if (ua !== ub) { apart[ua]!.push(ub); apart[ub]!.push(ua); }
    }
    this.apart = csr(apart);

    this.storeCnt = new Int32Array(stores.length * m);
    this.storeDistinct = new Int32Array(stores.length);
    this.traitCnt = new Int32Array(names.length * m);
    this.traitDistinct = new Int32Array(names.length);
    this.groupDistinct = new Int32Array(m);
    this.group = new Int32Array(m).fill(-1);
    this.v[2] = baseAsync;

    const ranked = this.ids.map((id, i) => [id, i] as const).sort((a, b) => cmp(a[0], b[0]));
    this.compsByRank = Int32Array.from(ranked.map(([, i]) => i));
    this.unitOfComp = Int32Array.from(this.ids.map((id) => unitOf.get(id)!));
    const utf8 = new TextEncoder();
    this.quoted = this.ids.map((id) => utf8.encode(JSON.stringify(id)));
  }

  /** No KEEP_APART partner of u is already in g. */
  canPlace(u: number, g: number): boolean {
    return this.canJoin(u, g, this.group);
  }

  /** No KEEP_APART partner of u has group g in `labels` (a full or partial labelling). */
  canJoin(u: number, g: number, labels: ArrayLike<number>): boolean {
    const { start, items } = this.apart;
    for (let i = start[u]!; i < start[u + 1]!; i++) if (labels[items[i]!] === g) return false;
    return true;
  }

  place(u: number, g: number): void {
    const m = this.m;
    const grp = this.group;
    let s = this.sync;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const o = grp[s.items[i]!]!;
      if (o >= 0 && o !== g) this.v[0] = this.v[0]! + s.extra[i]!;
    }
    s = this.async;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) if (grp[s.items[i]!] === g) this.v[2] = this.v[2]! + s.extra[i]!;
    s = this.storesOf;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const st = s.items[i]!;
      const at = st * m + g;
      if (this.storeCnt[at] === 0) {
        if (this.storeDistinct[st]! > 0) this.v[1] = this.v[1]! + this.storeWeight[st]!;
        this.storeDistinct[st] = this.storeDistinct[st]! + 1;
      }
      this.storeCnt[at] = this.storeCnt[at]! + 1;
    }
    s = this.traitsOf;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const l = s.items[i]!;
      const at = l * m + g;
      if (this.traitCnt[at] === 0) {
        if (this.traitDistinct[l]! > 0) this.v[3] = this.v[3]! + 1;
        this.traitDistinct[l] = this.traitDistinct[l]! + 1;
        if (this.groupDistinct[g]! > 0) this.v[4] = this.v[4]! + 1;
        this.groupDistinct[g] = this.groupDistinct[g]! + 1;
      }
      this.traitCnt[at] = this.traitCnt[at]! + 1;
    }
    grp[u] = g;
  }

  unplace(u: number, g: number): void {
    const m = this.m;
    const grp = this.group;
    grp[u] = -1;
    let s = this.sync;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const o = grp[s.items[i]!]!;
      if (o >= 0 && o !== g) this.v[0] = this.v[0]! - s.extra[i]!;
    }
    s = this.async;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) if (grp[s.items[i]!] === g) this.v[2] = this.v[2]! - s.extra[i]!;
    s = this.storesOf;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const st = s.items[i]!;
      const at = st * m + g;
      this.storeCnt[at] = this.storeCnt[at]! - 1;
      if (this.storeCnt[at] === 0) {
        this.storeDistinct[st] = this.storeDistinct[st]! - 1;
        if (this.storeDistinct[st]! > 0) this.v[1] = this.v[1]! - this.storeWeight[st]!;
      }
    }
    s = this.traitsOf;
    for (let i = s.start[u]!; i < s.start[u + 1]!; i++) {
      const l = s.items[i]!;
      const at = l * m + g;
      this.traitCnt[at] = this.traitCnt[at]! - 1;
      if (this.traitCnt[at] === 0) {
        this.traitDistinct[l] = this.traitDistinct[l]! - 1;
        if (this.traitDistinct[l]! > 0) this.v[3] = this.v[3]! - 1;
        this.groupDistinct[g] = this.groupDistinct[g]! - 1;
        if (this.groupDistinct[g]! > 0) this.v[4] = this.v[4]! - 1;
      }
    }
  }

  /** Vector of a full labelling (unit → group); leaves the engine empty. */
  evaluate(labels: ArrayLike<number>): number[] {
    for (let u = 0; u < this.m; u++) this.place(u, labels[u]!);
    const v = [...this.v];
    for (let u = this.m - 1; u >= 0; u--) this.unplace(u, labels[u]!);
    return v;
  }

  /** Groups of a full labelling, members string-sorted, groups sorted by first member. */
  groupsOf(labels: ArrayLike<number>): string[][] {
    const position = new Map<number, number>();
    const out: string[][] = [];
    for (let r = 0; r < this.compsByRank.length; r++) {
      const c = this.compsByRank[r]!;
      const g = labels[this.unitOfComp[c]!]!;
      let p = position.get(g);
      if (p === undefined) { p = out.length; position.set(g, p); out.push([]); }
      out[p]!.push(this.ids[c]!);
    }
    return out;
  }

  /** `candidateId(groupsOf(labels))` without building strings (see costs.ts). */
  idOf(labels: ArrayLike<number>): string {
    const position = new Int32Array(this.m).fill(-1);
    const buckets: number[][] = [];
    for (let r = 0; r < this.compsByRank.length; r++) {
      const c = this.compsByRank[r]!;
      const g = labels[this.unitOfComp[c]!]!;
      if (position[g] === -1) { position[g] = buckets.length; buckets.push([]); }
      buckets[position[g]!]!.push(c);
    }
    const h = new Fnv64();
    h.byte(0x5b);
    buckets.forEach((b, i) => {
      if (i) h.byte(0x2c);
      h.byte(0x5b);
      b.forEach((c, j) => { if (j) h.byte(0x2c); h.bytes(this.quoted[c]!); });
      h.byte(0x5d);
    });
    h.byte(0x5d);
    return `X-${h.hex()}`;
  }
}
