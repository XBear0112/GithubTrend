import type { Candidate } from '../types.js';
import type { GitHubClient } from './client.js';

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
}

function dateOf(v: unknown, field: string): string {
  if (typeof v !== 'string' || v.length < 10) {
    throw new TypeError(`repo.${field} must be a date string, got ${String(v)}`);
  }
  return v.slice(0, 10);
}

function optionalDate(v: unknown): string {
  return typeof v === 'string' && v.length >= 10 ? v.slice(0, 10) : '';
}

function optionalString(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

function optionalBool(v: unknown): boolean {
  return v === true;
}

/** 从 REST / Search 的仓库对象映射为 Candidate；缺关键字段抛 TypeError。 */
export function toCandidate(apiRepo: unknown): Candidate {
  const r = asRecord(apiRepo);
  if (r === null) throw new TypeError('repo must be an object');

  const id = r['id'];
  const fullName = r['full_name'];
  const stars = r['stargazers_count'];
  const createdAt = r['created_at'];

  if (typeof id !== 'number' || !Number.isFinite(id)) {
    throw new TypeError(`repo.id must be a finite number, got ${String(id)}`);
  }
  if (typeof fullName !== 'string' || fullName.length === 0) {
    throw new TypeError(`repo.full_name must be a non-empty string, got ${String(fullName)}`);
  }
  if (typeof stars !== 'number' || !Number.isFinite(stars)) {
    throw new TypeError(`repo.stargazers_count must be a finite number, got ${String(stars)}`);
  }
  if (typeof createdAt !== 'string' || createdAt.length < 10) {
    throw new TypeError(`repo.created_at must be a date string, got ${String(createdAt)}`);
  }

  const owner = asRecord(r['owner']);
  const license = asRecord(r['license']);
  const topics = r['topics'];

  return {
    id,
    name: fullName,
    description: optionalString(r['description']),
    topics: Array.isArray(topics) ? topics.filter((t): t is string => typeof t === 'string') : [],
    lang: optionalString(r['language']),
    license: optionalString(license?.['spdx_id']),
    homepage: optionalString(r['homepage']),
    createdAt: dateOf(createdAt, 'created_at'),
    pushedAt: optionalDate(r['pushed_at']),
    stars,
    fork: optionalBool(r['fork']),
    archived: optionalBool(r['archived']),
    disabled: optionalBool(r['disabled']),
    avatar: optionalString(owner?.['avatar_url']) ?? '',
  };
}

/** GET /repos/{owner}/{repo} */
export async function fetchRepo(client: GitHubClient, fullName: string): Promise<Candidate> {
  const parts = fullName.split('/');
  const path = parts.map((p) => encodeURIComponent(p)).join('/');
  const { data } = await client.getJson<unknown>(`/repos/${path}`);
  return toCandidate(data);
}
