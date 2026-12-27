import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CountSignals, Preferences, QuantumProblem } from './contract.js';

// Test helper (not used by the stage): reads Quantum Studio's parity fixtures (knowledge/quantum/parity/,
// produced by Studio's own code, see make_parity.py), converts Studio's `Architecture` into a
// QuantumProblem, and translates Studio's Vietnamese texts into this port's English templates so the
// tests can compare strings exactly.

export const PARITY_DIR = join(import.meta.dirname, '..', '..', '..', 'knowledge', 'quantum', 'parity');
export type Json = any;
export const fixture = (name: string): Json => JSON.parse(readFileSync(join(PARITY_DIR, `${name}.json`), 'utf8'));

/** Studio `component_profiles`: manual characteristics, then `"<ISO> · <requirement id>"` for every allocation of a non-duplicate requirement. */
export function studioProfiles(arch: Json): Record<string, string[]> {
  const profiles: Record<string, string[]> = {};
  for (const c of arch.components) profiles[c.id] = [...(c.characteristics ?? [])];
  for (const r of arch.requirements ?? []) {
    if (r.duplicate_of) continue;
    for (const a of r.quality_allocations ?? []) {
      const label = `${a.characteristic} · ${r.id}`;
      for (const id of a.component_ids) if (!profiles[id]!.includes(label)) profiles[id]!.push(label);
    }
  }
  return profiles;
}

/** Studio `Architecture` → QuantumProblem. Edge ids are Studio's `E<n>` (1-based). */
export function toProblem(arch: Json): QuantumProblem {
  return {
    components: arch.components.map((c: Json) => ({ id: c.id, name: c.name })),
    edges: arch.interactions.map((e: Json, i: number) => ({
      id: `E${i + 1}`, source: e.source, target: e.target, mode: e.mode, weight: e.weight ?? 1,
      localTransaction: Boolean(e.local_transaction), basis: e.basis ?? '',
    })),
    stores: (arch.stores ?? []).map((s: Json) => ({ id: s.id, name: s.name, members: s.members, policy: s.policy, weight: s.weight ?? 1, basis: s.basis ?? '' })),
    keepApart: (arch.keep_apart ?? []).map((p: Json) => ({ left: p.left, right: p.right, basis: p.basis })),
    labels: studioProfiles(arch),
  };
}

export const toPrefs = (p: Json): Preferences => ({ sync: p.sync, data: p.data, asyncSeam: p.async_seam, characteristics: p.characteristics });

export const toSignals = (s: Json): CountSignals => ({
  syncClusters: s.sync_clusters,
  maxQuantaWithoutCuttingSync: s.max_quanta_without_cutting_sync,
  maxQuantaIfUnknownEdgesAreSync: s.max_quanta_if_unknown_edges_are_sync,
  clusterCharacteristics: s.cluster_characteristics,
  componentsByCharacteristicSet: s.components_by_characteristic_set,
  distinctComponentCharacteristicSets: s.distinct_component_characteristic_sets,
  dataStoreCount: s.data_store_count,
  storesSpanningClusters: s.stores_spanning_clusters,
  keepApartPairs: s.keep_apart_pairs,
  minQuanta: s.min_quanta,
  edges: s.edges,
});

export const toVector = (v: Json) => ({
  syncCross: v.sync_cross, dataSplit: v.data_split, asyncShared: v.async_shared,
  characteristicSpread: v.characteristic_spread, characteristicMix: v.characteristic_mix,
});

export const toCriteria = (rows: Json[]) => rows.map((c) => ({ ruleId: c.rule_id, assessment: c.assessment, evidenceIds: c.evidence_ids }));

const AXES: Record<string, string> = {
  'SYNC qua ranh giới': 'SYNC across boundaries', 'tách kho dữ liệu': 'data store split', 'ASYNC giữ chung': 'ASYNC kept together',
  'đặc tính rải': 'characteristic spread', 'đặc tính trộn': 'characteristic mix',
};
const deltas = (list: string) => list.split(', ').map((d) => d.replace(/^(.*) ([+-]\d+)$/, (_, axis: string, n: string) => `${AXES[axis] ?? axis} ${n}`)).join(', ');

/** Studio's Vietnamese template → this port's English template (one line per template in quantum_count.py). */
const TEMPLATES: [RegExp, (...m: string[]) => string][] = [
  [/^(\S+) (\S+)→(\S+) là SYNC nhưng nằm ở hai quantum \(S69-DEFINITION\)\.$/, (_, e, s, t) => `${e} ${s}→${t} is SYNC but lies in two quanta (S69-DEFINITION).`],
  [/^(\S+) (\S+)→(\S+) chưa rõ mode mà bị cắt; chỉ tách được ở chỗ ASYNC \(S75\)\.$/, (_, e, s, t) => `${e} ${s}→${t} has an unknown mode and is cut; a split is allowed only at an ASYNC edge (S75).`],
  [/^Tách (\d+) kho dữ liệu qua ranh giới quantum \(S73-SHARED-DB\)\.$/, (_, n) => `Splits ${n} data store(s) across quantum boundaries (S73-SHARED-DB).`],
  [/^(\d+) lần trộn đặc tính khác nhau trong một quantum \(S69-SCOPE\)\.$/, (_, n) => `${n} mix(es) of different characteristics inside one quantum (S69-SCOPE).`],
  [/^Phương án (.+) tốt hơn hoặc bằng trên mọi trục chi phí\.$/, (_, o) => `Option ${o} is better than or equal on every cost axis.`],
  [/^Thiếu component: (.*)$/, (_, l) => `Missing components: ${l}`],
  [/^Component không tồn tại: (.*)$/, (_, l) => `Unknown components: ${l}`],
  [/^Component nằm ở nhiều quantum: (.*)$/, (_, l) => `Components in more than one quantum: ${l}`],
  [/^Có quantum rỗng\.$/, () => 'A quantum is empty.'],
  [/^Vi phạm ràng buộc cứng (.*)$/, (_, rest) => `Breaks hard constraint ${rest}`],
  [/^LLM chọn (\d+) nhưng chỉ có (\d+) cụm gắn bằng SYNC\/ràng buộc giữ chung; theo S69-DEFINITION dùng k=(\d+)\. Muốn nhiều quantum hơn thì đổi cạnh SYNC cần cắt sang ASYNC ở bước 3\.$/,
    (_, k, u) => `The LLM chose ${k}, but only ${u} clusters are joined by SYNC edges or keep-together rules; by S69-DEFINITION use k=${u}. To get more quanta, change the SYNC edge that would be cut to ASYNC in step 3.`],
  [/^Giữ k của LLM: nhất quán với các cụm SYNC và ràng buộc cứng\.$/, () => "Keeps the LLM's k: consistent with the SYNC clusters and hard constraints."],
  [/^k=(\d+) lớn hơn số cụm SYNC \((\d+)\): mọi cách chia k quantum phải cắt ít nhất một lời gọi SYNC, trái định nghĩa quantum \(S69-DEFINITION\) trừ khi đổi cạnh đó sang ASYNC\.$/,
    (_, k, u) => `k=${k} is larger than the number of SYNC clusters (${u}): every split into k quanta cuts at least one SYNC call, against the quantum definition (S69-DEFINITION) unless that edge becomes ASYNC.`],
  [/^k=(\d+) cần cắt cạnh UNKNOWN \((\d+) cạnh chưa rõ mode\); nếu chúng là SYNC thì chỉ có (\d+) cụm\. Xác nhận mode ở bước 3 trước khi chia nhỏ\.$/,
    (_, k, n, c) => `k=${k} cuts an edge of UNKNOWN mode (${n} edges of unknown mode); if they are SYNC there are only ${c} clusters. Confirm the mode in step 3 before splitting further.`],
  [/^k=(\d+) nhỏ hơn mức tối thiểu (\d+) do có cặp KEEP_APART\.$/, (_, k, l) => `k=${k} is below the minimum ${l} required by a KEEP_APART pair.`],
  [/^k=1 nhưng các component có bộ đặc tính khác nhau \((.*)\); S69-DIFFERING: xem phương án nhiều quantum hơn\.$/,
    (_, sets) => `k=1 but the components have different characteristic sets (${sets.replaceAll(': không có', ': none')}); S69-DIFFERING: consider an option with more quanta.`],
  [/^Tiêu chí cần căn cứ từ input nhưng không trích ID nào: (.*)\.$/, (_, ids) => `Criteria that need evidence from the input cite no id: ${ids}.`],
  [/^Rẻ nhất theo hàm chi phí trong ba phương án\.(.*)$/, (_, rest) => `Cheapest of the options by score + tax.${translate(rest)}`],
  [/^So với A: (.*?)\.( Không qua.*)?$/, (_, list, rest) => `Compared with A: ${deltas(list)}.${rest ? translate(rest) : ''}`],
  [/^Cùng chi phí với A; chỉ khác số quantum \(S40, S19\)\.(.*)$/, (_, rest) => `Same cost as A; only the number of quanta differs (S40, S19).${translate(rest)}`],
  [/^ Không qua guard số quantum: phải cắt lời gọi SYNC\/UNKNOWN \(S69, S75\)\.$/, () => ' Does not pass the quantum-count guard: it cuts a SYNC/UNKNOWN call (S69, S75).'],
  [/^(SYNC qua ranh giới|tách kho dữ liệu|ASYNC giữ chung|đặc tính rải|đặc tính trộn) ([+-]\d+)$/, (_, axis, n) => `${AXES[axis]} ${n}`],
  [/^Code: số cụm SYNC$/, () => 'Code: number of SYNC clusters'],
  [/^Code: số cụm nếu UNKNOWN là SYNC$/, () => 'Code: number of clusters if UNKNOWN edges are SYNC'],
  [/^Bộ giải: phương án dẫn đầu bước 6$/, () => 'Solver: step 6 leading partition'],
  [/^LLM k=(\d+) \(chưa qua guard\)$/, (_, k) => `LLM k=${k} (did not pass the guard)`],
  [/^Code: k=(\d+) để so sánh \(chưa qua guard\)$/, (_, k) => `Code: k=${k} for comparison (did not pass the guard)`],
  [/^(.*) bỏ căn cứ không tồn tại (.*)\.$/, (_, rule, ids) => `${rule.replace(/:$/, '')}: dropped evidence ids that do not exist: ${ids}.`],
];

export function translate(text: string): string {
  if (text === '') return '';
  for (const [re, to] of TEMPLATES) {
    const m = text.match(re);
    if (m) return to(...m);
  }
  if (/^(LLM k=\d+( → guard k=\d+)?)$/.test(text)) return text;
  if (/^[A-Za-z]/.test(text) && !/[ạảãàáâậầấẩẫăắằẳẵặđêếềểễệôốồổỗộơớờởỡợưứừửữựíìỉĩịóòỏõọúùủũụýỳỷỹỵ]/i.test(text)) return text;
  throw new Error(`No English template for Studio text: ${text}`);
}

export const translateAll = (list: string[]): string[] => list.map(translate);
