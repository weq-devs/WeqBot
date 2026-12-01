import { WebRequestError } from '../web/http';

export function guildText(value: unknown): string {
  return typeof value === 'string' ? Buffer.from(value, 'base64').toString('utf8') : '';
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function readGuildItems(value: unknown, field: string): Record<string, unknown>[] {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new WebRequestError('decode', `QQ 频道响应字段 ${field} 格式无效`);
  }
  return value;
}
