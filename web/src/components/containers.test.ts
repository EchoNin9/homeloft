import { describe, expect, it } from 'vitest';
import type { Entity } from '../client';
import { composeName, containerProblem, containerSections, formatDuration, imageParts, metricsFor, portsOf, projectOf, startedAt, updateFor, uptime } from './containers';
import { DEFAULT_PREFS, organize, stateText, updateInfo, warnings } from './util';

const c = (name: string, state = 'running', attributes: Record<string, unknown> = {}): Entity => ({
  entity_id: `sensor.docker_${name.replace(/-/g, '_')}`, state, last_changed: '', attributes: { friendly_name: name, ...attributes },
});
const u = (title: string, state = 'off'): Entity => ({
  entity_id: `update.wud_container_local_${title.replace(/-/g, '_')}`, state, last_changed: '', attributes: { title, installed_version: '1.0', latest_version: '1.1' },
});
const now = Date.parse('2026-01-05T12:00:00Z');

describe('containers', () => {
  it('reads the compose project and service from the name', () => {
    expect(composeName('homeloft-socket-proxy-1')).toEqual({ project: 'homeloft', service: 'socket-proxy' });
    expect(composeName('photos')).toBeNull();
    expect(composeName('my-app')).toBeNull();
  });
  it('flags stopped and unhealthy ones only', () => {
    expect(['running', 'exited', 'restarting', 'unavailable'].map((s) => containerProblem(c('a', s)))).toEqual(['', 'exited', 'restarting', 'unavailable']);
    expect(containerProblem(c('a', 'running', { health: 'unhealthy' }))).toBe('unhealthy');
    expect(containerProblem(c('a', 'running', { health: 'starting' }))).toBe('');
  });
  it('puts problems first, projects A-Z, standalone last', () => {
    const s = containerSections([c('photos'), c('zoo-a-1'), c('homeloft-wud-1'), c('homeloft-bridge-1', 'exited')]);
    expect(s.map(([, t, l]) => [t, l.map((x) => x.attributes.friendly_name)])).toEqual([
      ['Needs attention', ['homeloft-bridge-1']], ['homeloft', ['homeloft-wud-1']], ['zoo', ['zoo-a-1']], ['Other containers', ['photos']],
    ]);
  });
  it('matches updates by exact title, else by id, never by prefix', () => {
    const all = [u('homeloft-wud-10'), u('homeloft-wud-1')];
    expect(updateFor(c('homeloft-wud-1'), all)).toBe(all[1]);
    expect(updateFor(c('homeloft-bridge-1'), all)).toBeUndefined();
    const untitled = { ...u('app'), attributes: {} };
    expect(updateFor(c('app'), [untitled])).toBe(untitled);
  });
  it('measures uptime from started_at', () => {
    const at = (iso: string, state = 'running') => uptime(c('a', state, { started_at: iso }), now);
    expect(at('2026-01-02T08:00:00.123456789Z')).toBe('3 d 3 h');
    expect(at('2026-01-05T12:00:30Z')).toBe('under a minute'); // clock skew
    expect(at('2026-01-02T08:00:00Z', 'exited')).toBeNull();
    expect(at('')).toBeNull();
    expect(startedAt(c('a', 'created', { started_at: '0001-01-01T00:00:00Z' }))).toBeNull();
    expect([59_999, 60_000, 3_600_000, 3_900_000, 86_400_000].map(formatDuration)).toEqual(['under a minute', '1 min', '1 h', '1 h 5 min', '1 d']);
  });
  it('splits image references', () => {
    const p = (image: string) => imageParts(c('a', 'running', { image }));
    expect(p('ghcr.io/x/y:stable')).toEqual({ image: 'ghcr.io/x/y', tag: 'stable' });
    expect(p('reg.local:5000/y')).toEqual({ image: 'reg.local:5000/y', tag: 'latest' });
    expect(p('y:1@sha256:abc')).toEqual({ image: 'y', tag: '1' });
    expect(imageParts(c('a'))).toBeNull();
  });
  it('view shows containers only, favourites stay in their project, hidden ones drop out', () => {
    const list = [c('homeloft-a-1'), c('homeloft-b-1'), c('homeloft-c-1'), u('homeloft-a-1')];
    const p = { ...DEFAULT_PREFS, group: 'containers' as const, favs: ['sensor.docker_homeloft_b_1'], hidden: ['sensor.docker_homeloft_c_1'] };
    const ids = (showHidden: boolean) => organize(list, '', { ...p, showHidden }).map(([k, , l]) => [k, l.map((x) => x.entity_id)]);
    expect(ids(false)).toEqual([['proj:homeloft', ['sensor.docker_homeloft_a_1', 'sensor.docker_homeloft_b_1']]]);
    expect(ids(true)[1]).toEqual(['_hidden', ['sensor.docker_homeloft_c_1']]);
    expect(organize([u('x')], '', p)).toEqual([]);
  });
  it('prefers the compose label over the name', () => {
    expect(projectOf(c('photos', 'running', { project: 'media' }))).toBe('media');
    expect(projectOf(c('homeloft-a-1', 'running', { project: null }))).toBe('homeloft');
  });
  it('lists published ports once', () => {
    expect(portsOf(c('a', 'running', { ports: '8080:80/tcp 8080:80/tcp 53:53/udp ' }))).toEqual(['8080 → 80/tcp', '53 → 53/udp']);
    expect(portsOf(c('a'))).toEqual([]);
  });
  it('keeps metrics with their container and out of the lists', () => {
    const m = (id: string): Entity => ({ entity_id: `sensor.container_${id}`, state: '1.5', last_changed: '', attributes: { unit_of_measurement: '%' } });
    const all = [c('a-b-1'), m('a_b_1_cpu'), m('a_b_1_memory'), m('a_b_10_cpu'), m('gone_cpu')];
    expect(metricsFor(all[0]!, all).map((x) => x.entity_id)).toEqual(['sensor.container_a_b_1_cpu', 'sensor.container_a_b_1_memory']);
    const listed = (filter: string, p = {}) => organize(all, filter, { ...DEFAULT_PREFS, ...p }).flatMap(([, , l]) => l.map((x) => x.entity_id)).sort();
    expect(listed('')).toEqual(['sensor.container_a_b_10_cpu', 'sensor.container_gone_cpu', 'sensor.docker_a_b_1']);
    expect(listed('a_b_1_cpu')).toEqual(['sensor.container_a_b_1_cpu']);
    expect(listed('', { favs: ['sensor.container_a_b_1_cpu'] })).toContain('sensor.container_a_b_1_cpu');
    expect(listed('', { group: 'containers' })).toEqual(['sensor.docker_a_b_1']);
  });
  it('a metric value never raises a service warning', () => {
    expect(warnings([{ entity_id: 'sensor.container_a_cpu', state: '0', last_changed: '', attributes: {} }])).toEqual([]);
  });
  it('words the tile', () => {
    expect(stateText(c('a', 'running', { started_at: '2026-01-05T08:00:00Z' }), now)).toBe('Running · up 4 h');
    expect(stateText(c('a', 'running', { health: 'unhealthy', started_at: '2026-01-05T08:00:00Z' }), now)).toBe('Unhealthy · up 4 h');
    expect(stateText(c('a', 'exited'), now)).toBe('Exited');
  });
  it('gives update steps for any compose project', () => {
    expect(updateInfo(u('homeloft-socket-proxy-1', 'on'))).toMatchObject({ project: 'homeloft', service: 'socket-proxy' });
    // container_name: the whole name is the best guess at the service, not its tail.
    expect(updateInfo(u('my-app', 'on'))).toMatchObject({ project: '', service: 'my-app', steps: ['sudo /usr/local/bin/docker compose up -d my-app'] });
  });
});
