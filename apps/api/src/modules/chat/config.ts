import { ChatAiSettingsService } from './ai-settings-service'
import {
  type ChatConfig,
  type ChatConfigOverrides,
  getChatConfig,
} from './service'

/**
 * 运行期读取 chat 配置：每次请求从 galrc_ai_chat_settings 实时读 DB（不缓存进程
 * 启动值），DB 有值用 DB，DB 空回落环境变量 —— 后台「AI 问答配置」保存后下一次提问
 * 立即生效，无需重启 API。
 *
 * DB 读失败按「DB 无配置」回落 env，保证问答不被配置表拖垮；日志里不出现任何密钥。
 */
export async function resolveChatConfig(
  env: Record<string, string | undefined> = process.env,
): Promise<ChatConfig> {
  let overrides: ChatConfigOverrides | null = null
  try {
    overrides = await ChatAiSettingsService.loadConfigOverrides()
  } catch (error) {
    console.error(
      JSON.stringify({
        tag: 'chat',
        warn: 'chat_settings_load_failed',
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
  return getChatConfig(env, overrides)
}
