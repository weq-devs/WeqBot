import { WebRequestError } from '../web/http';
import { type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { guildText, isRecord } from './records';

export interface GuildCurrentUserInfo {
  tinyId: string;
  nickname: string;
  memberName: string;
  raw: Record<string, unknown>;
}

/** 由服务端通过当前票据识别账号，读取其在指定频道的资料。 */
export async function getGuildCurrentUserInfo(
  credential: GuildWebCredential,
  guildId: string,
  signal?: AbortSignal,
): Promise<GuildCurrentUserInfo> {
  const target = guildPageTarget(guildId);
  if (!target.guildId) throw new TypeError('QQ 频道用户资料需要内部频道 ID');
  const data = await requestGuildRpc(credential, 'cmd0xf88.GetGroupProUserInfo/HandleProcess', {
    queryFlag: 'fetchCurrentGuildUserInfo',
    referer: target.referer,
    oidb: { uint32_service_type: 1, uint32_command: '0xf88' },
    body: {
      uint64_guild_id: guildId,
      msg_filter: {
        uint32_nick_name: 1,
        uint32_head_info: 1,
        uint32_need_group_pro_profile: 1,
        uint32_avatar_meta: 1,
        uint32_gender: 1,
        uint32_url: 1,
        uint32_birthday: 1,
        uint64_join_time: 1,
        uint32_country: 1,
        uint32_province: 1,
        uint32_city: 1,
        uint32_constellation: 1,
        uint32_full_birthday: 1,
        uint32_full_age: 1,
        uint32_city_id: 1,
        uint32_face_auth_status: 1,
        uint32_member_name: 1,
        uint32_member_role: 1,
        uint32_member_type: 1,
        uint32_member_tag: 0,
      },
    },
    signal,
  });
  const info = data.msg_user_info;
  if (
    !isRecord(info) ||
    typeof info.uint64_member_tinyid !== 'string' ||
    !/^\d+$/.test(info.uint64_member_tinyid)
  ) {
    throw new WebRequestError('decode', 'QQ 频道用户资料缺少 uint64_member_tinyid');
  }
  return {
    tinyId: info.uint64_member_tinyid,
    nickname: guildText(info.bytes_nick_name),
    memberName: guildText(info.bytes_member_name),
    raw: info,
  };
}
