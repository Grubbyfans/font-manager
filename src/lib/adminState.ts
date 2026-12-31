import {
  loadCoverageSources,
  loadCoverageVerification,
  loadLicensesIndex,
  loadManifest,
  loadReadingProfile,
  loadSchema,
  type ManifestLoadError,
} from './manifest';
import type { CoverageSources, CoverageVerification, LicensesIndex, Manifest, ReadingProfile } from '../types';
import { readBaseTree, readRepoBytes, readRepoText } from './pipeline';
import type { OpContext } from './ops';

export interface FreshRepoState {
  manifest: Manifest;
  licensesIndex: LicensesIndex;
  schema: Record<string, unknown>;
  changelog: string;
  headSha: string;
  baseFiles: Map<string, number>;
  coverage: { profile: ReadingProfile; sources: CoverageSources; verification: CoverageVerification };
}

/** 读取远端最新状态（绕过缓存），确保操作计划基于最新 manifest 与 HEAD。 */
export async function loadFreshRepoState(opts: { withTree?: boolean } = {}): Promise<FreshRepoState> {
  const [manifest, licensesIndex, schema, changelog, readingProfile, sources, verification] = await Promise.all([
    loadManifest(),
    loadLicensesIndex(),
    loadSchema(),
    readRepoText('CHANGELOG.md'),
    loadReadingProfile(),
    loadCoverageSources(),
    loadCoverageVerification(),
  ]);
  const coverage = { profile: readingProfile, sources, verification };
  let headSha = '';
  let baseFiles = new Map<string, number>();
  if (opts.withTree) {
    const tree = await readBaseTree();
    headSha = tree.headSha;
    baseFiles = tree.files;
  }
  return { manifest, licensesIndex, schema, changelog, headSha, baseFiles, coverage };
}

export function makeOpContext(state: FreshRepoState): OpContext {
  return {
    manifest: state.manifest,
    licensesIndex: state.licensesIndex,
    coverage: state.coverage,
    readText: (path) => (path === 'CHANGELOG.md' ? state.changelog : undefined),
    readBytes: (path) => readRepoBytes(path),
  };
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

export type { ManifestLoadError };
