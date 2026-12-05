import path from 'node:path';

export interface GitPlace {
  branch: string;
  repo: string;
}

export function args(folder: string): string[] {
  return ['-C', folder, 'rev-parse', '--abbrev-ref', 'HEAD', '--path-format=absolute', '--git-common-dir'];
}

export function parse(out: string): GitPlace {
  const [branch = '', common = ''] = out.split('\n').map((l) => l.trim());
  if (common === '') return { branch, repo: '' };
  const repo = path.basename(common) === '.git' ? path.dirname(common) : common;
  return { branch, repo };
}
