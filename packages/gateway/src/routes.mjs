export const GITLAB_ORIGIN = 'https://git.tsinghua.edu.cn';
export const MADMODEL_ORIGIN = 'https://madmodel.cs.tsinghua.edu.cn';
export const MADMODEL_IDENTITY_URL = 'https://id.tsinghua.edu.cn/do/off/ui/auth/login/form/d736f067a6705ab942df52f958a0f23b/0?/authLogin';

export const ASSESSMENT_ORIGIN = 'https://jxgl.cic.tsinghua.edu.cn';
export const ASSESSMENT_HOME = ASSESSMENT_ORIGIN + '/jxpg/f/xs/main';
export const ASSESSMENT_LIST = ASSESSMENT_ORIGIN + '/jxpg/f/jxpg/wj/xs/pgkcList';

/** HTTPS browser origins for legacy campus applications. The upstream scheme
 * follows the existing core URL catalog; WebVPN's wire connection stays TLS. */
export const DEFAULT_UPSTREAM_ORIGINS = Object.freeze({
  'https://zhjw.cic.tsinghua.edu.cn': 'http://zhjw.cic.tsinghua.edu.cn',
  // The selection SSO advertises HTTPS, but the application serves HTTP only
  // (also normalized by core/zhjwxk/client.ts before redeeming tickets).
  'https://zhjwxk.cic.tsinghua.edu.cn': 'http://zhjwxk.cic.tsinghua.edu.cn',
  'https://myhome.tsinghua.edu.cn': 'http://myhome.tsinghua.edu.cn',
  [ASSESSMENT_ORIGIN]: 'http://jxgl.cic.tsinghua.edu.cn',
  'https://yhdf.tsinghua.edu.cn': 'http://yhdf.tsinghua.edu.cn',
  'https://zzjl.graduate.tsinghua.edu.cn': 'http://zzjl.graduate.tsinghua.edu.cn',
});

/** @param {readonly string[]} origins */
export function withSecureCampusOrigins(origins) {
  const result = new Set(origins);
  for (const [alias, upstream] of Object.entries(DEFAULT_UPSTREAM_ORIGINS)) if (result.has(upstream)) result.add(alias);
  return [...result];
}
