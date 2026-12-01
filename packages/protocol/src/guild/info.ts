import { WebRequestError } from '../web/http';
import { GuildRpcError, type GuildWebCredential, guildPageTarget, requestGuildRpc } from './http';
import { guildText, isRecord, readGuildItems } from './records';

export interface GuildSubchannel {
  channelId: string;
  name: string;
  /** 网页协议类型。1 为文字，2 为语音，7 为论坛。 */
  type: number;
  raw: Record<string, unknown>;
}

export interface GuildSubchannelCategory {
  categoryId: string;
  name: string;
  /** 保留服务端返回的子频道顺序。 */
  channelIds: string[];
  raw: Record<string, unknown>;
}

export interface GuildInfo {
  guildId: string;
  guildNumber: string;
  name: string;
  profile: string;
  memberCount: number | null;
  channels: GuildSubchannel[];
  /** 网页没有选择论坛板块时，发帖使用的隐藏子频道。 */
  defaultPostChannelId?: string;
  categories: GuildSubchannelCategory[];
  uncategorized: GuildSubchannelCategory | null;
  raw: Record<string, unknown>;
}

const METHOD = 'cmd0x907e.Cmd0x907e/HandleProcess';

function readId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new WebRequestError('decode', `QQ 频道响应字段 ${field} 格式无效`);
  }
  return value;
}

function checkResult(entry: Record<string, unknown>, command: string): void {
  const result = entry.uint32_result;
  if (typeof result === 'number' && result !== 0) {
    throw new GuildRpcError(`${METHOD} (${command})`, 0, result, guildText(entry.bytes_err_msg));
  }
}

function readCategory(row: Record<string, unknown>): GuildSubchannelCategory {
  return {
    categoryId: readId(row.uint64_category_id, 'uint64_category_id'),
    name: guildText(row.bytes_category_name),
    channelIds: readGuildItems(row.rpt_msg_channel_info, 'rpt_msg_channel_info').map((item) =>
      readId(item.uint64_channel_id, 'uint64_channel_id'),
    ),
    raw: row,
  };
}

/** 从频道短号或内部 ID 读取频道资料、子频道和分类。 */
export async function getGuildInfo(
  credential: GuildWebCredential,
  guild: string,
  signal?: AbortSignal,
): Promise<GuildInfo> {
  const { guildId, referer } = guildPageTarget(guild);
  const data = await requestGuildRpc(credential, METHOD, {
    referer,
    queryFlag: 'guild_fetchGuildInfo',
    oidb: { uint32_service_type: 1 },
    bareUin: true,
    body: {
      cmd0xf57_req: {
        msg_field_filter: {
          msg_guild_info_filter: {
            uint32_guild_number: 1,
            uint32_member_num: 1,
            uint32_guild_name: 1,
            uint32_navigation: 1,
            uint32_cover_seq: 1,
            uint32_face_seq: 1,
            uint32_profile: 1,
            uint32_vistor_interaction: 1,
            uint32_vistor_face_distinguish: 1,
            uint32_vistor_interaction_all_switch: 1,
            uint32_medals: 1,
            uint32_shutup_expire_time: 1,
            uint32_speak_threshold: 1,
            uint32_guild_common_switch: 1,
            uint32_owner_set_member_show_switch: 1,
            uint32_guild_status: 1,
            guild_publish_post_must_choose_topic: 1,
            guild_new_common_switch: 1,
            uint32_is_visible_for_visitor: 1,
          },
          msg_cmd_uin_info_filter: {
            uint32_join_time: 1,
            uint32_role: 1,
            uint32_is_banned: 1,
            uint64_shutup_expire_time: 1,
          },
        },
        rpt_req_guild_info_list: [guildId ? { uint64_guild_id: guildId } : {}],
      },
      cmd0xf5d_req: {
        rpt_uint64_guild_id: [guildId ?? null],
        msg_field_filter: {
          uint32_category_info: 1,
          uint32_is_channel_admin: 1,
          uint32_my_read_seq: 0,
          uint32_my_speak_permission_type: 1,
          uint32_show_private_channel: 1,
        },
        uint32_client_source_flag: 1,
        channel_info_filter: {
          msg_text_channel_info_filter: { uint32_is_need_sub_type_id: 1 },
          uint32_is_need_channel_type: 1,
          uint32_is_need_name: 1,
          uint32_is_need_speak_permission: 1,
          uint32_last_msg_seq: 1,
          uint32_need_show: 1,
          uint32_slow_mode_key: 1,
          uint32_start_slow_mode: 1,
        },
      },
      ...(guildId ? {} : { guild_num: guild }),
      guild_info_type: 132,
    },
    signal,
  });
  const info = isRecord(data.cmd0xf57_rsp)
    ? readGuildItems(data.cmd0xf57_rsp.rpt_rsp_guild_info_list, 'rpt_rsp_guild_info_list')[0]
    : undefined;
  if (!info) throw new WebRequestError('decode', 'QQ 频道响应缺少频道资料');
  checkResult(info, '0xf57');
  const resolvedId = readId(info.uint64_guild_id, 'uint64_guild_id');
  const profile = info.msg_guild_info;
  if (!isRecord(profile)) throw new WebRequestError('decode', 'QQ 频道响应缺少 msg_guild_info');
  const channelInfo = isRecord(data.cmd0xf5d_rsp)
    ? readGuildItems(data.cmd0xf5d_rsp.rpt_msg_guild_info_list, 'rpt_msg_guild_info_list')[0]
    : undefined;
  if (!channelInfo) throw new WebRequestError('decode', 'QQ 频道响应缺少子频道列表');
  checkResult(channelInfo, '0xf5d');
  const channels = readGuildItems(channelInfo.rpt_msg_channel_list, 'rpt_msg_channel_list').map(
    (row) => {
      if (typeof row.uint32_channel_type !== 'number') {
        throw new WebRequestError('decode', 'QQ 子频道响应缺少频道类型');
      }
      return {
        channelId: readId(row.uint64_channel_id, 'uint64_channel_id'),
        name: guildText(row.bytes_channel_name),
        type: row.uint32_channel_type,
        raw: row,
      };
    },
  );
  const categories = readGuildItems(channelInfo.rpt_msg_category_info, 'rpt_msg_category_info').map(
    readCategory,
  );
  const uncategorized = channelInfo.msg_no_classify_category_info;
  const defaultPostChannel = channels.find(({ raw }) => raw.uint32_hidden_post_channel === 1);
  return {
    guildId: resolvedId,
    guildNumber: guildText(profile.bytes_guild_number),
    name: guildText(profile.bytes_guild_name),
    profile: guildText(profile.bytes_profile),
    memberCount: typeof profile.uint32_member_num === 'number' ? profile.uint32_member_num : null,
    channels,
    ...(defaultPostChannel ? { defaultPostChannelId: defaultPostChannel.channelId } : {}),
    categories,
    uncategorized: isRecord(uncategorized) ? readCategory(uncategorized) : null,
    raw: data,
  };
}
