import { BRANCH, REPO_FULL_NAME } from '../../config';
import { bytesToBase64Chunked } from '../base64';
import { assertSafeChanges, type FileChange } from '../repo';
import { assertPrivateRepo, invalidateContentCache } from './content';
import {
  ConflictError,
  GitHubApiError,
  githubRequest,
  type GitCommitResponse,
  type GitRefResponse,
  type GitTreeEntry,
  type GitTreeResponse,
  type RequestDeps,
} from './api';

export interface CommitProgress {
  stage: 'ref' | 'tree' | 'blob' | 'tree-create' | 'commit' | 'ref-update' | 'done';
  message: string;
  index?: number;
  total?: number;
}

export interface CommitRequest {
  message: string;
  changes: FileChange[];
  /** 计划生成时读取到的分支 HEAD；提交前若不一致立即中止，绝不强制覆盖 */
  expectedHead?: string;
  branch?: string;
  onProgress?: (p: CommitProgress) => void;
}

export interface CommitResult {
  commitSha: string;
  treeSha: string;
  parentSha: string;
  filesChanged: number;
  filesAdded: number;
  filesUpdated: number;
  filesDeleted: number;
  htmlUrl: string;
}

/**
 * 通过 Git Database API 把一组文件变更与 manifest 放在同一个 Commit 中原子提交。
 *
 * 流程：读取 HEAD -> 读取 Base Tree -> 创建 Blob -> 创建 Tree -> 再次确认 HEAD 未变化
 *      -> 创建 Commit -> 更新分支引用（force: false）。
 * 任一步失败都不会产生只更新了一半的提交；并发修改会中止而不是覆盖。
 */
export async function commitChanges(req: CommitRequest, deps: RequestDeps = {}): Promise<CommitResult> {
  if (!req.message.trim()) throw new Error('提交说明不能为空');
  if (!req.changes.length) throw new Error('没有需要提交的变更');
  assertSafeChanges(req.changes);
  // 写入前强制校验仓库私有可见性；Public 时立即中止，不产生任何 Blob / Commit 请求
  await assertPrivateRepo(deps);

  const branch = req.branch ?? BRANCH;
  const progress = req.onProgress ?? (() => {});
  const base = `/repos/${REPO_FULL_NAME}/git`;

  progress({ stage: 'ref', message: '读取远端分支 HEAD…' });
  const ref = await githubRequest<GitRefResponse>(`${base}/ref/heads/${encodeURIComponent(branch)}`, {}, deps);
  const headSha = ref.object.sha;

  if (req.expectedHead && headSha !== req.expectedHead) {
    throw new ConflictError(
      'HEAD_CHANGED',
      `远端分支 ${branch} 已更新（期望 ${req.expectedHead.slice(0, 7)}，实际 ${headSha.slice(0, 7)}），已中止提交。请重新加载仓库状态后再操作。`,
    );
  }

  progress({ stage: 'tree', message: '读取仓库文件树…' });
  const headCommit = await githubRequest<GitCommitResponse>(`${base}/commits/${headSha}`, {}, deps);
  const baseTreeSha = headCommit.tree.sha;
  const baseTree = await githubRequest<GitTreeResponse>(`${base}/trees/${baseTreeSha}?recursive=1`, {}, deps);
  if (baseTree.truncated) {
    throw new Error('仓库文件树过大，GitHub 返回结果被截断，无法安全构建提交');
  }
  const existingPaths = new Set(baseTree.tree.filter((e) => e.type === 'blob').map((e) => e.path));

  // 校验删除目标真实存在，避免“删除不存在的文件”造成静默不一致
  for (const change of req.changes) {
    if (change.kind === 'delete' && !existingPaths.has(change.path)) {
      throw new ConflictError('DELETE_MISSING', `要删除的文件在远端不存在：${change.path}`);
    }
  }

  // 创建 Blob（字体文件以 base64 分块编码上传）
  const upserts = req.changes.filter((c) => c.kind === 'upsert');
  const deletes = req.changes.filter((c) => c.kind === 'delete');
  const blobShas = new Map<string, string>();
  for (let i = 0; i < upserts.length; i += 1) {
    const change = upserts[i];
    progress({
      stage: 'blob',
      message: `上传文件 ${i + 1}/${upserts.length}：${change.path}`,
      index: i + 1,
      total: upserts.length,
    });
    const content = bytesToBase64Chunked(change.bytes ?? new Uint8Array());
    const blob = await githubRequest<{ sha: string }>(
      `${base}/blobs`,
      { method: 'POST', body: { content, encoding: 'base64' } },
      deps,
    );
    blobShas.set(change.path, blob.sha);
  }

  // 构建新 Tree
  const entries: Array<{ path: string; mode: string; type: 'blob'; sha: string | null }> = [];
  for (const change of upserts) {
    entries.push({ path: change.path, mode: '100644', type: 'blob', sha: blobShas.get(change.path)! });
  }
  for (const change of deletes) {
    entries.push({ path: change.path, mode: '100644', type: 'blob', sha: null });
  }

  progress({ stage: 'tree-create', message: '创建新的 Git Tree…' });
  const newTree = await githubRequest<{ sha: string }>(
    `${base}/trees`,
    { method: 'POST', body: { base_tree: baseTreeSha, tree: entries } },
    deps,
  );

  // 创建 Commit 之前再次确认 HEAD 未发生变化
  const refCheck = await githubRequest<GitRefResponse>(`${base}/ref/heads/${encodeURIComponent(branch)}`, {}, deps);
  if (refCheck.object.sha !== headSha) {
    throw new ConflictError(
      'HEAD_CHANGED',
      '提交前检测到远端分支发生了新的提交，已中止本次提交，请重新加载仓库状态后再操作。',
    );
  }

  progress({ stage: 'commit', message: '创建 Commit…' });
  const newCommit = await githubRequest<GitCommitResponse>(
    `${base}/commits`,
    { method: 'POST', body: { message: req.message, tree: newTree.sha, parents: [headSha] } },
    deps,
  );

  progress({ stage: 'ref-update', message: '更新分支引用…' });
  try {
    await githubRequest<GitRefResponse>(
      `${base}/refs/heads/${encodeURIComponent(branch)}`,
      { method: 'PATCH', body: { sha: newCommit.sha, force: false } },
      deps,
    );
  } catch (err) {
    if (err instanceof GitHubApiError && (err.status === 422 || err.status === 409)) {
      throw new ConflictError('REF_UPDATE_FAILED', '更新分支引用失败：远端分支在此期间被其他提交更新，已中止（未强制覆盖）。');
    }
    throw err;
  }

  const added = upserts.filter((c) => !existingPaths.has(c.path)).length;
  const updated = upserts.length - added;

  invalidateContentCache();
  progress({ stage: 'done', message: '提交完成' });
  return {
    commitSha: newCommit.sha,
    treeSha: newTree.sha,
    parentSha: headSha,
    filesChanged: req.changes.length,
    filesAdded: added,
    filesUpdated: updated,
    filesDeleted: deletes.length,
    htmlUrl: `https://github.com/${REPO_FULL_NAME}/commit/${newCommit.sha}`,
  };
}

export type { GitTreeEntry };
