import { randomBytes } from 'node:crypto';

const PASSWORDLESS_HASH_PREFIX = 'nopass$';

/**
 * 通过 QQ 一键开通的账户没有用户自设的密码。
 *
 * 这里用一个不会被 scrypt 校验解析的前缀做标记：`verifySecret` 解析失败会直接返回
 * 不匹配，所以这类账户永远无法用密码登录，同时系统仍能区分「从未设置密码」和
 * 「设置过密码」两种情况，从而允许用户首次设置密码、自助注销。
 */
export function createPasswordlessHash(): string {
  return `${PASSWORDLESS_HASH_PREFIX}${randomBytes(24).toString('base64url')}`;
}

export function isPasswordlessHash(hash: string): boolean {
  return hash.startsWith(PASSWORDLESS_HASH_PREFIX);
}
