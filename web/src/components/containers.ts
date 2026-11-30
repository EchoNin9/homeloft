import type { Entity } from '../client';

/** NAS container sensors and their update entities (docs/contract.md "NAS container sensors"). */
const SENSOR = 'sensor.docker_';
const METRIC = 'sensor.container_';
const UPDATE = 'update.wud_container_local_';

export const isContainer = (e: Entity): boolean => e.entity_id.startsWith(SENSOR);

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The container's own name (`friendly_name`), or the entity id's tail. */
const nameOf = (e: Entity): string => str(e.attributes.friendly_name) || e.entity_id.slice(SENSOR.length);

/**
 * Compose's default `<project>-<service>-<n>`, or null for a name set with `container_name`.
 * ponytail: read from the name, so a project name containing '-' splits in the wrong place.
 */
export function composeName(name: string): { project: string; service: string } | null {
  const m = /^([^-]+)-(.+)-\d+$/.exec(name);
  return m ? { project: m[1]!, service: m[2]! } : null;
}

/** What's wrong with a container, or '' when it's running and not unhealthy. */
export function containerProblem(e: Entity): string {
  return e.state !== 'running' ? e.state : e.attributes.health === 'unhealthy' ? 'unhealthy' : '';
}

/** The update entity for a container, if the update checker watches it. */
export function updateFor(e: Entity, all: Entity[]): Entity | undefined {
  const name = nameOf(e);
  const id = UPDATE + e.entity_id.slice(SENSOR.length);
  const updates = all.filter((u) => u.entity_id.startsWith(UPDATE));
  return updates.find((u) => u.attributes.title === name) ?? updates.find((u) => u.entity_id === id);
}

/** CPU and memory sensors of a container, when the monitor reports them. */
export function metricsFor(e: Entity, all: Entity[]): Entity[] {
  const base = METRIC + e.entity_id.slice(SENSOR.length);
  return [`${base}_cpu`, `${base}_memory`].flatMap((id) => all.find((x) => x.entity_id === id) ?? []);
}

/** Ids of every metric sensor that belongs to a reported container. They live in its details, not in lists. */
export function metricIds(all: Entity[]): Set<string> {
  return new Set(all.filter(isContainer).flatMap((e) => {
    const base = METRIC + e.entity_id.slice(SENSOR.length);
    return [`${base}_cpu`, `${base}_memory`];
  }));
}

/** Compose project: the label when the monitor sends it, else read from the name. */
export const projectOf = (e: Entity): string => str(e.attributes.project) || (composeName(nameOf(e))?.project ?? '');

/** Published ports as "8080 → 80/tcp", without the IPv4/IPv6 duplicates. */
export function portsOf(e: Entity): string[] {
  const list = str(e.attributes.ports).split(/\s+/).filter(Boolean);
  return [...new Set(list)].map((p) => p.replace(':', ' → '));
}

/** Containers view: problems first, then one section per compose project A-Z, others last. Keeps input order. */
export function containerSections(list: Entity[]): Array<[string, string, Entity[]]> {
  const bad = list.filter(containerProblem);
  const projects = new Map<string, Entity[]>();
  for (const e of list) {
    if (containerProblem(e)) continue;
    const p = projectOf(e);
    projects.set(p, [...(projects.get(p) ?? []), e]);
  }
  const rest = [...projects].sort(([a], [b]) => (!a ? 1 : !b ? -1 : a.localeCompare(b)));
  return [
    ...(bad.length ? [['_problem', 'Needs attention', bad] as [string, string, Entity[]]] : []),
    ...rest.map(([p, es]): [string, string, Entity[]] => [`proj:${p}`, p || 'Other containers', es]),
  ];
}

/** "3 d 4 h", "4 h 5 min", "5 min", "under a minute". */
export function formatDuration(ms: number): string {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return 'under a minute';
  const [d, h, min] = [Math.floor(m / 1440), Math.floor(m / 60) % 24, m % 60];
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return min ? `${h} h ${min} min` : `${h} h`;
  return `${min} min`;
}

/** When Docker started it, or null (Docker reports year 1 for a container that never started). */
export function startedAt(e: Entity): number | null {
  const t = Date.parse(str(e.attributes.started_at));
  return Number.isFinite(t) && t > 0 ? t : null;
}

/** Time since Docker started it. Not `last_changed`, which resets whenever Home Assistant restarts. */
export function uptime(e: Entity, nowMs = Date.now()): string | null {
  const t = startedAt(e);
  return e.state === 'running' && t !== null ? formatDuration(Math.max(0, nowMs - t)) : null;
}

/** Split an image reference into name and tag. A registry port isn't a tag; a digest is dropped. */
export function imageParts(e: Entity): { image: string; tag: string } | null {
  const ref = str(e.attributes.image).replace(/@sha256:.*$/, '');
  if (!ref) return null;
  const m = /^(.*):([^/:]+)$/.exec(ref);
  return m ? { image: m[1]!, tag: m[2]! } : { image: ref, tag: 'latest' };
}
