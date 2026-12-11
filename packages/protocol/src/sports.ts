/** QQ 运动裸 SSO 接口；不包含抓包的四字节长度前缀。 */
import { message } from './protobuf';
import { invokeTrpc } from './oidb/invoke';
import type { TrpcNative } from './transport';

const STEP_INFO = message([
  { name: 'uin', tag: 1, type: 'uint64' },
  { name: 'steps', tag: 2, type: 'uint32' },
  { name: 'wording', tag: 3, type: 'string' },
  { name: 'jumpUrl', tag: 5, type: 'string' },
]);
const STEP_CARD = message([
  { name: 'type', tag: 1, type: 'uint32' },
  { name: 'wording', tag: 2, type: 'string' },
  { name: 'token', tag: 3, type: 'string' },
  { name: 'date', tag: 4, type: 'string' },
]);

export interface UserStepParams {
  uin: number | string;
}

export interface UserStepResult {
  uin: string;
  steps: number;
  wording: string;
  jumpUrl: string;
  card: { type: number; wording: string; token: string; date: string } | null;
  notice: string;
}

function unsigned(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} 必须是非负安全整数`);
}

export namespace GetUserStep {
  export const cmd = 'trpc.qq_sports.user_server.CommInfo.SsoUserStep';
  export const reqSchema = message([
    { name: 'uin', tag: 1, type: 'uint64' },
    { name: 'type', tag: 2, type: 'uint32' },
  ]);
  export const respSchema = message([
    { name: 'info', tag: 1, type: STEP_INFO },
    { name: 'card', tag: 2, type: STEP_CARD },
    { name: 'notice', tag: 3, type: 'string' },
  ]);

  export function serialize(params: UserStepParams): Record<string, unknown> {
    const uin = String(params.uin);
    if (!/^[1-9]\d{0,19}$/.test(uin) || BigInt(uin) > 0xffffffffffffffffn)
      throw new Error('uin 必须是有效的正整数 QQ 号');
    if (typeof params.uin === 'number' && !Number.isSafeInteger(params.uin))
      throw new Error('uin 超出安全整数范围，请传字符串');
    return { uin, type: 1 };
  }

  export function deserialize(body: Record<string, unknown>): UserStepResult {
    const info = body.info as Record<string, unknown> | undefined;
    if (!info?.uin) throw new Error('QQ 运动查询回包缺少账号信息');
    const card = body.card as Record<string, unknown> | undefined;
    return {
      uin: String(info.uin),
      steps: Number(info.steps ?? 0),
      wording: String(info.wording ?? ''),
      jumpUrl: String(info.jumpUrl ?? ''),
      card: card
        ? {
            type: Number(card.type ?? 0),
            wording: String(card.wording ?? ''),
            token: String(card.token ?? ''),
            date: String(card.date ?? ''),
          }
        : null,
      notice: String(body.notice ?? ''),
    };
  }

  export async function invoke(
    nt: TrpcNative,
    sessionId: number,
    params: UserStepParams,
  ): Promise<UserStepResult> {
    const result = await invokeTrpc(nt, sessionId, GetUserStep, params);
    if (result.uin !== String(params.uin)) throw new Error('QQ 运动查询回包账号不匹配');
    return result;
  }
}

export interface StepRecord {
  /** Unix 秒时间戳，不是毫秒。 */
  time: number;
  steps: number;
}

export interface ReportStepsParams {
  data: readonly StepRecord[];
  /** 调用方提供自己的设备型号与设备标识。 */
  model: string;
  imei: string;
  version?: string;
  osVersion?: string;
  zone?: string;
  lastRecordTime?: number;
  mode?: number;
  stepSource?: number;
  foreground?: number;
}

export interface ReportStepsResult {
  code: number;
  msg: string;
}

export namespace ReportSteps {
  export const cmd = 'yundong_report.steps';
  export const reqSchema = message([
    {
      name: 'client',
      tag: 1,
      type: message([
        { name: 'platform', tag: 1, type: 'uint32' },
        { name: 'osVersion', tag: 2, type: 'string' },
        { name: 'version', tag: 3, type: 'string' },
      ]),
    },
    { name: 'json', tag: 2, type: 'string' },
  ]);
  export const respSchema = message([{ name: 'json', tag: 2, type: 'string' }]);

  export function serialize(params: ReportStepsParams): Record<string, unknown> {
    if (!params.data.length) throw new Error('上报步数记录不能为空');
    if (!params.model.trim() || !params.imei.trim()) throw new Error('设备型号和标识不能为空');
    const data = params.data.map(({ time, steps }) => {
      unsigned(time, 'time');
      unsigned(steps, 'steps');
      if (time > 0xffffffff) throw new Error('time 必须是 Unix 秒时间戳');
      return { type: 1, time, steps };
    });
    const lastRecordTime = params.lastRecordTime ?? 0;
    unsigned(lastRecordTime, 'lastRecordTime');
    const mode = params.mode ?? 1;
    const stepSource = params.stepSource ?? 0;
    const foreground = params.foreground ?? 1;
    for (const [name, value] of Object.entries({ mode, stepSource, foreground }))
      unsigned(value, name);
    const version = params.version ?? '9.3.75';
    return {
      client: { platform: 109, osVersion: params.osVersion ?? '13', version },
      json: JSON.stringify({
        oauth_consumer_key: 1002,
        data,
        version,
        lastRecordTime,
        model: params.model,
        zone: params.zone ?? 'GMT+08:00 Asia/Shanghai',
        imei: params.imei,
        mode,
        stepSource,
        foreground,
      }),
    };
  }

  export function deserialize(body: Record<string, unknown>): ReportStepsResult {
    if (typeof body.json !== 'string') throw new Error('QQ 运动上报回包缺少 JSON');
    const result: unknown = JSON.parse(body.json);
    if (
      !result ||
      typeof result !== 'object' ||
      !('code' in result) ||
      !Number.isInteger(result.code) ||
      !('msg' in result) ||
      typeof result.msg !== 'string'
    )
      throw new Error('QQ 运动上报回包格式错误');
    const code = result.code as number;
    if (code !== 0) throw new Error(`QQ 运动上报失败: code=${code} msg=${result.msg}`);
    return { code, msg: result.msg };
  }

  export function invoke(
    nt: TrpcNative,
    sessionId: number,
    params: ReportStepsParams,
  ): Promise<ReportStepsResult> {
    return invokeTrpc(nt, sessionId, ReportSteps, params);
  }
}
