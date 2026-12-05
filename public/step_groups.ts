export interface BlockIn {
  type: string;
  id?: string;
  name?: string;
  status?: string;
  sent?: unknown;
  images?: unknown[];
}
export interface ItemIn {
  id: string;
  role: string;
  blocks?: BlockIn[];
}
export interface StepGroup {
  label: string;
  status: 'running' | 'error' | 'done';
}
export interface Groups {
  blocks: Map<string, { group: string; first: boolean }>;
  groups: Map<string, StepGroup>;
}

function shows(b: BlockIn): boolean {
  return b.sent !== undefined || (b.images?.length ?? 0) > 0;
}

export function stepGroups(
  items: readonly ItemIn[],
  nameOf: (name: string | undefined) => string = (n) => n ?? 'Tool',
): Groups {
  const out: Groups = { blocks: new Map(), groups: new Map() };
  let run: { ref: string; b: BlockIn }[] = [];
  const end = (): void => {
    if (run.length >= 2) {
      const key = run[0]?.b.id ?? run[0]?.ref ?? '';
      const counts = new Map<string, number>();
      for (const { b } of run) counts.set(nameOf(b.name), (counts.get(nameOf(b.name)) ?? 0) + 1);
      const names = [...counts].map(([n, c]) => (c > 1 ? `${n} ×${String(c)}` : n)).join(', ');
      const status = run.some(({ b }) => b.status === 'running')
        ? 'running'
        : run.some(({ b }) => b.status === 'error')
          ? 'error'
          : 'done';
      out.groups.set(key, { label: `${String(run.length)} steps · ${names}`, status });
      for (const [i, { ref }] of run.entries()) out.blocks.set(ref, { group: key, first: i === 0 });
    }
    run = [];
  };
  for (const it of items) {
    if (it.role !== 'assistant') {
      end();
      continue;
    }
    for (const [i, b] of (it.blocks ?? []).entries()) {
      if (b.type === 'tool' && !shows(b)) run.push({ ref: `${it.id}:${String(i)}`, b });
      else end();
    }
  }
  end();
  return out;
}
