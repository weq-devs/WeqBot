import { parse as parseDevalue } from 'devalue';
import { type DefaultTreeAdapterMap, parse as parseHtml } from 'parse5';
import { isRecord } from './records';

type NuxtReviver = (value: unknown) => unknown;
type HtmlNode = DefaultTreeAdapterMap['node'];

export interface NuxtSsrOptions {
  /** 对应页面的 data-nuxt-data，用于区分同一文档中的多个 Nuxt 应用。 */
  appId?: string;
  /** 页面自定义的 Nuxt payload reviver。 */
  revivers?: Record<string, NuxtReviver>;
}

export interface NuxtSsrPayload extends Record<string, unknown> {
  data?: unknown;
  state?: unknown;
  pinia?: unknown;
  serverRendered?: unknown;
}

function findPayloadScript(html: string, appId?: string): DefaultTreeAdapterMap['element'] | null {
  const nodes: HtmlNode[] = [parseHtml(html)];
  let fallback: DefaultTreeAdapterMap['element'] | null = null;
  while (nodes.length > 0) {
    const node = nodes.pop()!;
    if (
      'tagName' in node &&
      node.tagName === 'script' &&
      node.namespaceURI === 'http://www.w3.org/1999/xhtml'
    ) {
      const attrs = Object.fromEntries(node.attrs.map(({ name, value }) => [name, value]));
      if (attrs.type?.toLowerCase() === 'application/json') {
        if (appId !== undefined && attrs['data-nuxt-data'] === appId) return node;
        if (appId === undefined) {
          if (attrs.id === '__NUXT_DATA__') return node;
          if (attrs['data-nuxt-data'] !== undefined) fallback ??= node;
        }
      }
    }
    if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) nodes.push(node.childNodes[i]!);
    }
  }
  return fallback;
}

const unwrap = (value: unknown): unknown => value;

function decodeEmptyRef(value: unknown): unknown {
  switch (value) {
    case '_':
      return undefined;
    case '0n':
      return 0n;
    case 'NaN':
      return Number.NaN;
    default:
      return typeof value === 'string' ? JSON.parse(value) : value;
  }
}

/** 从 HTML 读取内嵌的 Nuxt JSON payload，展开共享引用及常见 Nuxt 包裹值。 */
export function parseNuxtSsrHtml(
  html: string,
  options: NuxtSsrOptions = {},
): NuxtSsrPayload | null {
  const script = findPayloadScript(html, options.appId);
  if (!script) return null;
  const text = script.childNodes.flatMap((node) => ('value' in node ? [node.value] : [])).join('');
  try {
    const value: unknown = parseDevalue(text, {
      Reactive: unwrap,
      ShallowReactive: unwrap,
      Ref: unwrap,
      ShallowRef: unwrap,
      EmptyRef: decodeEmptyRef,
      EmptyShallowRef: decodeEmptyRef,
      NuxtError: unwrap,
      NuxtIsland: unwrap,
      ...options.revivers,
    });
    if (!isRecord(value)) throw new Error('Nuxt payload 根值不是对象');
    return value;
  } catch (cause) {
    throw new Error('无法解码 Nuxt JSON payload', { cause });
  }
}
