# Context Agent 多后端模型接入调研

核验于 2026-12-14 · 面向用户本机运行的开源版本 · 适用任务为无人值守的短时上下文整理

## 1. 决策摘要

**首期提供三个入口**，分别是「使用本机模型」「连接 ChatGPT」「使用 API 密钥或兼容地址」。底层共用 Chat Completions、Responses、Messages 三种请求格式。先让用户看到数据会发给谁、扣哪个账户，再用合成数据测试所选模型。没有授权时保持停用。

- **已有订阅**。符合条件的开源本地客户端可用 [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source) 获得用户明确授予的 Responses 调用权。Claude 部分套餐可[关联 Console 领取 API 额度](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)。OpenCode Go [公开提供应用调用端点](https://opencode.ai/docs/console/go)。这三条分别复用登录、账单抵扣、套餐专用 API。
- **已有免费额度**。先选纯本地模型。公开、非敏感项目可选 Gemini API 免费层、OpenRouter 免费模型或 OpenCode 免费模型。显式锁定免费路由，额度耗尽即停。不要用真实私有仓库试连。
- **已有企业额度**。先接受组织提供的兼容网关和部署名，再按需求做云身份。已有云账户不保证赠金能抵扣具体地区和模型。
- **最大风险**。把订阅密钥可填入某个编程工具误解为允许任意后台任务。即使用户全程在本机运行，百炼、Kimi Code 等的交互限制仍然适用。用户勾选同意无法解除厂商禁令。

### 证据与边界

| 证据层 | 能证明什么 | 本文如何使用 |
|---|---|---|
| 厂商条款、帮助中心、开发者协议 | 指定产品、身份、客户端与用途的授权或限制 | 判断能否作为独立客户端发布。具体购买地区、企业合同和管理员策略还需匹配 |
| 项目官方文档、源码 | 某版本实际集成方式 | 说明技术可行性。项目获得的合作权限无法转授 |
| 社区实测、故障报告 | 某个时间、账户和版本的观察 | 单独注明成功或失败。不能推算封号概率，也不能保证持续可用 |
| 本文工程判断 | 适配度、实现成本和优先级 | 未登录个人账户、未消耗额度、未跑延迟基准。表中无实测性能排名 |

源码基线为 [OpenClaw 8e89e17](https://github.com/openclaw/openclaw/tree/8e89e1781e1c5463a990d3d5434e222c0132f6ce) 与 [OpenCode 6eb263b](https://github.com/anomalyco/opencode/tree/6eb263ba964d0a41449538d5d3fc94cb24b62990)。下文源码链接锁定提交，在线政策链接随厂商更新。本文聚焦文本推理，排除仅提供图像、音视频、搜索、嵌入的插件。风险按当前后台用途判断，属于工程选型依据。

## 2. OpenClaw 如何把账户接入模型

### 2.1 从模型名到实际请求

1. **选择模型与路由**。[官方目录](https://docs.openclaw.ai/providers)按 `provider/model` 组织模型。[Provider 插件](https://docs.openclaw.ai/concepts/model-providers/control-ui-and-keys)承担登录、模型发现、请求适配和额度查询等差异。自定义 [models.providers](https://docs.openclaw.ai/concepts/model-providers/custom-providers) 可声明 base URL、API 类型、模型和认证。模型名相同也可能由不同账户、请求协议或 Agent 运行时执行。
2. **区分推理库与 Agent 运行时**。当前仓库有自己的 [@openclaw/ai 清单](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/packages/ai/package.json) 和 [ProviderModel、ProviderContext 等类型](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/packages/ai/src/provider-types.ts)，复用 openai、@anthropic-ai/sdk、@google/genai、TypeBox、Zod 等。不能以旧版 Pi 教程推断所有认证都由 pi-ai 负责。原生 Codex、Claude CLI、Copilot SDK 还可以接管整个回合，包含工具与会话生命周期。
3. **选择谁管理凭证**。[OAuth 说明](https://docs.openclaw.ai/concepts/oauth)和[凭证语义](https://docs.openclaw.ai/auth-credential-semantics)区分 API key、token、可刷新的 OAuth 档案与外部 CLI。可按 provider 排列多个 profile，指定账号或会话覆盖。共享基础库为 `~/.openclaw/state/openclaw.sqlite`，Agent 局部覆盖和路由状态在 `~/.openclaw/agents/<agentId>/agent/openclaw-agent.sqlite`。旧的 `auth-profiles.json`、`auth-state.json` 属于迁移场景。数据库存储本身不证明所有字段都已加密。
4. **管理续期**。[OAuth manager](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/src/agents/auth-profiles/oauth-manager.ts)和[档案锁](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/src/agents/auth-profiles/oauth-profile-lock.ts)协调并发。按 expires 判断有效期，刷新后写回原持有者，共享档案不会复制到各 Agent 独立轮换。Codex CLI 仅能在限定条件下初始化空档案。已有本地授权失效应提示重新认证，避免多个程序争用同一 refresh token。Context Agent 可借用“一个授权只有一个刷新者”的原则，省去跨工具导入和账户轮换。

### 2.2 OpenAI 的四条路线

| 路线 | 认证、执行和计费 | 对本项目的含义 |
|---|---|---|
| OpenAI Platform | `OPENAI_API_KEY` 对应 API 项目，用 [Responses 或 Chat 的结构化输出](https://developers.openai.com/api/docs/guides/structured-outputs) | 独立 API 账单，优先支持 strict schema 的模型 |
| OpenClaw 的 Codex 登录 | [OAuth 流程](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/extensions/openai/openai-chatgpt-oauth-flow.runtime.ts)生成 PKCE S256 与 state，经浏览器、回环回调或手工回传授权码换令牌，记录账号与有效期。另有[设备码入口](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/extensions/openai/openai-chatgpt-device-code.ts)。当前标准 ID 为 openai，旧 openai-codex 档案可迁移 | [OpenClaw 明示支持自己的 Codex 路线](https://docs.openclaw.ai/concepts/oauth)。未据此认定别的客户端可复制它的 client ID 或直连产品内部端点 |
| Sign in with ChatGPT，简称 SIWC | [OpenClaw 认证对照](https://docs.openclaw.ai/providers/openai/authentication)区分应用授权与 Codex 登录。SIWC 给符合条件的客户端授权使用公开 Responses，受计划、工作区和模型权限限制 | P0 可选登录。无需运行 Codex，也不读取 ChatGPT 对话。收费或远程托管发行应按[官方入口](https://developers.openai.com/siwc/token-sharing-open-source)另行申请 |
| 官方 Codex 运行时 | [OpenClaw 的路由规则](https://docs.openclaw.ai/providers/openai/runtimes)可让符合条件的官方端点使用原生 app-server，亦可显式选运行时。[app-server](https://developers.openai.com/codex/app-server)支持 stdio 双向 JSON-RPC、线程与事件。[codex exec](https://developers.openai.com/codex/noninteractive)默认可沿用 CLI 登录，适合一次性任务 | exec 是 Context Agent 可选的官方替代路径。不能把 OpenClaw 的原生运行时概括成每次 spawn exec。CLI 当前登录可能是 API key，不能保证扣订阅 |

**SIWC 最小落地流程**。按 [OpenAI 官方开源客户端示例](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt)保存稳定安装标识 `ext_agent_host_id`，用系统浏览器和本机回调完成动态注册、state、nonce、PKCE 校验。请求离线权限与资源调用权限，核对实际授予的 `resource.invoke` 和 `chatgpt.tokens.use.direct`，按签发的 client ID、账号和工作区保存连接。仅登录身份不代表有推理权。使用[会话指南](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)续期与退出，发现模型后执行一次无敏感信息的验证。

[预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)直接影响实现。HTTP 请求必须 `store:false`、`stream:true`，input 用数组，指令走 instructions 或 developer。省略 background、temperature、max_output_tokens、previous_response_id 等不支持字段。后台排队放在本机，读取 SSE 到 response.completed，再校验内容。用本机超时和输出长度保护，无法保证硬性计费上限。不要自动改用付费 key。按[界面指南](https://developers.openai.com/siwc/ui-ux-guidelines)显示消耗来源和管理入口，后台运行另行明确开启。

**CLI 取舍**。exec 的 `--json` 是事件流，业务 JSON 要用 `--output-schema` 并取最终消息。常驻 app-server 能摊薄进程启动成本，但要支持握手、取消、异常重启和线程隔离。两者都是 Agent，须隔离工作目录、禁止工具和外部 MCP、拒绝权限请求。不能可靠关闭副作用时不用于自动整理。

### 2.3 GitHub Copilot，先核对时间线

- **授权**。[GitHub Device Flow](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps)与 [OpenClaw 登录实现](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/extensions/github-copilot/login.ts)一致，显示用户码和验证页，按 interval 轮询，处理 slow_down、拒绝、过期。得到 GitHub 用户令牌后仍要检查 Copilot 权益和组织策略。设备授权本身不授予任意推理接口访问权。
- **旧换票与现状**。历史路径用 GitHub token 换短期 Copilot token，[社区 #12462](https://github.com/openclaw/openclaw/issues/12462)记录了换票 404。当前 [runtime-auth.ts](https://github.com/openclaw/openclaw/blob/8e89e1781e1c5463a990d3d5434e222c0132f6ce/extensions/github-copilot/runtime-auth.ts)查询 `/copilot_internal/user`，验证权益和 API 域名，用 GitHub token 作为模型请求凭证。[默认存储](https://docs.openclaw.ai/providers/github-copilot)是受保护的本地密钥和档案中的 tokenRef，区分 github.com 与企业租户。不能把旧换票写成今天的必经步骤。
- **可发布选择**。GitHub [明确支持 OpenCode](https://github.blog/changelog/2026-01-16-github-copilot-now-supports-opencode/)。对新客户端，应使用 [Copilot SDK 的认证选项](https://docs.github.com/en/copilot/how-tos/copilot-sdk/auth/authenticate)，优先沿用用户本机 Copilot CLI 登录，也可使用自己的 OAuth 应用或符合权限要求的细粒度 PAT。按[用量事件](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing)显示 AI credits。SDK 的 BYOK 使用用户提供的模型商凭证，另计费。OpenClaw 也提供独立 [SDK 运行时](https://docs.openclaw.ai/plugins/copilot)。第三方代理增加信任边界，不能改变上游授权。

### 2.4 Google，区分订阅权益、开发者抵扣和产品登录

- [Google 官方公告](https://github.com/google-gemini/gemini-cli/discussions/28017)与 [Gemini CLI 仓库](https://github.com/google-gemini/gemini-cli)说明，2026-06-18 起个人免费及 Google AI Pro / Ultra 的 Gemini CLI 消费者登录服务迁往 Antigravity CLI。企业授权、API key、Vertex 项目应各自核验。[OpenClaw](https://docs.openclaw.ai/providers/google)不再开放新的 Gemini CLI 或 Antigravity OAuth 设置，保留部分有效旧档案，显式配置的 Gemini CLI 可用 stream-json 执行。旧档案能读不代表消费者权益尚存。
- **Pro 用户仍有正规路径**。[Developer Program 权益](https://developers.google.com/profile/help/benefits?hl=en)列出 AI Pro 每月 10 美元的开发者抵扣，Ultra 按档次另计。先在[权益页](https://me.developers.google.com/)领取并关联 Cloud Billing，再使用对应项目的 Gemini API key 或云身份。[预付账户](https://developers.google.com/profile/help/faq)可能需先充值并保持正余额。核对项目、SKU 与到期日，额度用尽可能产生费用。不要把消费端点数按比例换算成 API tokens。
- **免费层**。从 AI Studio 获取 `GEMINI_API_KEY`，使用[官方兼容入口](https://ai.google.dev/gemini-api/docs/openai) `https://generativelanguage.googleapis.com/v1beta/openai/`。按[模型价格表](https://ai.google.dev/gemini-api/docs/pricing)和项目配额判断可用性。[附加条款](https://ai.google.dev/gemini-api/terms)对未付费服务有内容改进、人工审阅和不得提交个人、机密或敏感信息的要求，欧洲经济区、瑞士、英国等有不同数据规则。缺少适用依据时按严格规则处理。
- **Antigravity**。[服务条款](https://antigravity.google/terms)允许通过支持的接口使用原版运行时，包括 headless、ACP、子 Agent，同时禁止把 OAuth 权益搬到外部、修改绕过运行时、充当外部推理代理。Context Agent 需要的是可替换的纯模型调用，故不将它包装成 ModelProvider。读取本机已有会话与取得推理授权是两件事。

### 2.5 Anthropic，计费公告与第三方授权分别看

1. [Claude Code 合规页](https://code.claude.com/docs/en/legal-and-compliance)禁止第三方提供自己的 Claude.ai 登录或代用户用个人套餐凭证转发请求。不要导入 Claude Code OAuth、setup-token、浏览器会话或部署订阅转 API 代理。原版 Claude Code 有独立许可条件，包括遵守商业条款、保留原版和内置登录选择、最终用户自行认证与承担费用。详见[商业条款](https://www.anthropic.com/legal/commercial-terms)。
2. [2026-06-15 与 10-07 更新](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)说明原定 SDK 用量调整暂停，用户以套餐登录时 Claude Agent SDK 和 `claude -p` 仍消耗套餐限额。该计费说明没有授予复制 OAuth 的权限。[OpenClaw](https://docs.openclaw.ai/providers/anthropic)可调用同机原版 Claude CLI。对本项目，只有满足原版使用条件且能隔离副作用时才考虑作为独立执行选项。
3. **优先领取 API 抵扣**。符合资格的 Max、Ultra、Team 用户或团队所有者在 Billing 关联 Console 组织，使用该组织的 `ANTHROPIC_API_KEY` 调用 Messages。按[权益规则](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)检查七天资格、组织共享、周期过期与超额付费。不要向 Pro 用户承诺同等待遇。[Linked billing 测试版](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app)允许部分应用免交用户 key，实际上在应用组织执行，用户组织的保留和访问策略不会自动跟随。未核实通用自助接入资格。
4. **执法证据**。[社区 #559](https://github.com/openclaw/openclaw/issues/559)记录外部使用 Claude Code OAuth 被拒，[#46262](https://github.com/anthropics/claude-code/issues/46262)报告同一 CLI 在其他环境可用而由 Gateway 启动出现 402。[账号事件 #110379](https://github.com/anthropics/claude-code/issues/110379)是组织停用报告，无法证明由某种客户端导致。官方保留无预告执行限制的权利。请求被拒、额度耗尽、组织停用、个人封号应分别记录，未找到可靠封号率。

### 2.6 国内平台与聚合服务

| 账户 | OpenClaw 怎么接 | 厂商边界与可行替代 |
|---|---|---|
| OpenRouter | [openrouter](https://docs.openclaw.ai/providers/openrouter) 接 API key，模型名还带上游厂商前缀 | [官方 PKCE](https://openrouter.ai/docs/use-cases/oauth-pkce)可以通过浏览器授权换取用户控制的 API key，后续按 key 保管。[免费模型与 BYOK](https://openrouter.ai/support/)有各自费率、限制。固定模型、允许的上游与数据策略，避免随机免费路由改变 schema 能力 |
| DeepSeek | [deepseek](https://docs.openclaw.ai/providers/deepseek) 走 API key | [JSON Output](https://api-docs.deepseek.com/guides/json_mode)需明确提示 JSON 与示例，可能只返回空格，即便 finish_reason 为 stop。不要把网页免费账户当 API 余额 |
| 智谱国内与 Z.AI 国际 | [zai](https://docs.openclaw.ai/providers/zai)区分地区和通用、Coding 路由 | [国际站 FAQ](https://docs.z.ai/devpack/faq)限定受支持工具、专用路径和模型。国内[官方配置助手](https://docs.bigmodel.cn/cn/coding-plan/extension/coding-tool-helper)列出工具，未据此确认自研后台资格。两站分开判断，使用各自标准开放平台 key |
| MiniMax | [minimax 与 minimax-portal](https://docs.openclaw.ai/providers/minimax)分别为 key 与 OAuth。中国和海外发行区分别续期 | [Token Plan](https://platform.minimax.io/subscribe/token-plan)定位个人交互并推荐生产使用按量服务。[M Plan](https://platform.minimax.io/subscribe/coding-plan)支持多种工具。未核实该项目无人值守使用或复用其 OAuth 客户端的授权。按区选标准 API |
| Moonshot 与 Kimi Code | [Moonshot 和 Kimi Coding](https://docs.openclaw.ai/providers/moonshot)分开配置 | [会员说明](https://www.kimi.com/en/help/kimi-code/membership-guide)允许在第三方开发工具填 key，但[社区规范](https://www.kimi.com/en/help/kimi-code/community-guidelines)明确限个人交互。后台用开放平台 |
| 阿里云百炼 | [Qwen Cloud 插件](https://docs.openclaw.ai/providers/qwen)有 Standard、Coding 与独立 qwen-token-plan，需显式确认地区和 URL | [Coding Plan](https://help.aliyun.com/zh/model-studio/coding-plan-faq)与[Token Plan](https://help.aliyun.com/zh/model-studio/token-plan-faq)均限制自动化和自定义应用后端。选标准 DashScope，核实模型的试用额度 |
| 火山方舟 | [volcengine 与 volcengine-plan](https://docs.openclaw.ai/providers/volcengine)分通用与套餐 | [Coding Plan](https://docs.volcengine.com/docs/ark/coding-plan-personal-plan-overview?lang=zh)与[Agent Plan](https://docs.volcengine.com/docs/ark/agent-plan-personal-plan-overview?lang=zh)对文本 API 使用有限制并明确提示停用或封禁风险。选通用推理端点和已开通的模型或接入点 |
| OpenCode Zen / Go | [OpenClaw 文档](https://docs.openclaw.ai/providers/opencode)中为 opencode 与 opencode-go，均支持 OPENCODE_API_KEY，Go 另需权益 | 按[Console Inference](https://opencode.ai/docs/console/api/inference)匹配具体模型的 API 家族。普通根路径为 /inference，Go 为 /inference/go。避免把历史 /zen 别名当唯一出口。[Go](https://opencode.ai/docs/console/go)公开允许应用直接调用，核对工作区隐私、额度与超额配置 |

其他主流渠道可按[官方插件目录](https://docs.openclaw.ai/concepts/model-providers/official-provider-plugins)归类。Groq、Mistral、xAI、Cerebras 等优先验证兼容 API，Cloudflare AI Gateway、Vercel AI Gateway、LiteLLM、企业代理按网关身份接入。网关账户、上游 BYOK 与推理计费主体分别展示。不能仅凭兼容协议就推断支持同一参数、留存策略或免费配额。

**防止套餐透支**。[Go 的 Use balance 设置](https://opencode.ai/docs/console/go)允许达到套餐限额后继续扣工作区余额，Go Teams 初始开启。只想消费套餐时，先在控制台关闭该选项，再绑定 Go 路由。仅在本地禁止切换 provider 无法阻止服务端自动扣款。其他平台也应先核对组织级预算和自动充值。

**标准 API 核对入口**。可从[方舟通用协议说明](https://docs.volcengine.com/docs/ark/ai-tools-other-tools?lang=zh)、[百炼 OpenAI 兼容说明](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)、[Kimi 开放平台项目控制台](https://platform.kimi.com/console)确认地址或限额。预设中将地区、标准服务与订阅服务分开，尤其避免自动探测时先将通用令牌发往套餐地址。

### 2.7 云身份和本地端点

| 后端 | 认证与工程入口 | 关键差异 |
|---|---|---|
| AWS Bedrock | [OpenClaw](https://docs.openclaw.ai/providers/bedrock)使用 AWS SDK 凭证链与 Converse Stream。可接本机 profile、SSO、角色。AWS 也有[兼容 Chat API](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-chat-completions.html)，支持相应模型的 Bedrock API key 或 SigV4 | 先查区域、模型授权、推理配置和 IAM，兼容面以外才引入 Converse |
| Google Vertex AI | [官方兼容接口](https://cloud.google.com/vertex-ai/generative-ai/docs/start/openai)用项目、区域、ADC 获取短期访问令牌 | 用户本机 ADC 或工作负载身份自动续期。不要复制 gcloud 一次性令牌，勿误用 AI Studio key |
| Azure OpenAI / Foundry | [端点说明](https://learn.microsoft.com/en-us/azure/ai-studio/ai-services/concepts/endpoints)与[模型路由](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/responses-model-routing)。OpenAI v1 兼容部署用资源 key 或 Entra ID | 选择资源所在租户、具体端点和部署名。Entra 权限、通用 Foundry 模型和 Azure OpenAI 可支持不同协议 |
| Ollama | [OpenClaw](https://docs.openclaw.ai/providers/ollama)优先本地 11434 的 /api/chat，原生 [format 可传 schema](https://docs.ollama.com/capabilities/structured-outputs) | 本项目无工具调用，可先测试 [OpenAI 兼容 /v1](https://docs.ollama.com/api/openai-compatibility)。若能力不足再加原生适配，禁止默认选择云模型 |
| LM Studio | [OpenClaw](https://docs.openclaw.ai/providers/lmstudio)可使用本机 1234/v1 和可选服务令牌。[官方结构化输出](https://lmstudio.ai/docs/developer/openai-compat/structured-output)支持 response_format | 检查已加载模型与实际上下文，冷加载单独测 |
| llama.cpp / vLLM | [OpenClaw 自定义与本地插件](https://docs.openclaw.ai/concepts/model-providers/custom-providers)、[llama-server](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)、[vLLM](https://docs.vllm.ai/en/latest/features/structured_outputs/)均有可用路径 | 按服务版本验证 schema、模板、上下文和解码后端。远程 GPU 端点需单独授权。无外部 token 费仍有硬件、电费和模型许可成本 |

## 3. OpenCode 与其他开源 Agent 的启发

- **先连接再选模型**。[OpenCode Providers](https://opencode.ai/docs/providers)用 models.dev 提供初始目录，通过 `/connect` 和 `/models` 分离登录与选择。当前 [插件注册](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/plugin/provider.ts)、[核心依赖](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/package.json)、[连接类型](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/integration/connection.ts)和[SQLite 凭证表](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/credential/sql.ts)显示 @opencode/ai、AI SDK 接口、环境变量连接与保存的凭证可以共存。不要把读取其他版本的 auth.json 作为产品接口。
- **按账户发现能力**。[ChatGPT 插件](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/plugin/provider/chatgpt.ts)支持动态注册、按 client ID 缓存以及过期重连，文档将旧 Codex 登录标为 legacy。[Copilot 插件](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/plugin/provider/github-copilot.ts)使用设备授权、权益检查、企业域名及按路由选择的 session_token。不能与所有模型固定走一次旧换票画等号。[Claude Agent](https://github.com/anomalyco/opencode/blob/6eb263ba964d0a41449538d5d3fc94cb24b62990/packages/core/src/plugin/provider/claude-agent/index.ts)交给本机 Claude Code 运行。值得借鉴的是换账号立即重建可选列表。
- **免费与付费分组**。[OpenCode 模型说明](https://opencode.ai/docs/models)和 [Console API](https://opencode.ai/docs/console/api/inference)允许区分模型价格、实际扣款与套餐覆盖。推荐在界面展示“免费模型 / 套餐额度 / 按量计费 / 未知”，未知不显示零元。可复用已有 Console key，不强制向 Context Agent 注册。
- **复用宿主**。[Cline 的 VS Code 适配](https://github.com/cline/cline/blob/main/apps/vscode/src/sdk/vscode-lm/README.md)复用 [VS Code Language Model API](https://code.visualstudio.com/api/extension-guides/ai/language-model)，由用户主动操作触发授权与模型选择，省去手填密钥。适合未来编辑器内的手动整理，独立后台服务无法假设编辑器一直在线或已同意。
- **社区实测的限度**。[OpenClaw #8366](https://github.com/openclaw/openclaw/issues/8366)报告部分 Copilot Chat 路由可用、另一模型出现 421。[#67295](https://github.com/openclaw/openclaw/issues/67295)报告修正错误 base URL 后恢复。两例支持将账号、实际端点、模型、协议作为一组验证，均非当前厂商准入证明。

## 4. 通道横向评估

**合作**指以独立应用身份接入是否需另获厂商准入。否表示有自助入口或仅做本地配置，注册应用、付费、接受条款、管理员许可仍可能必要。是＊表示缺少覆盖本用途的公开授权，发布前需书面确认，不能据此推断存在可购买的合作方案。禁用路径即使技术上简单也不实施。

**风险**按目标用途评估。🟢 有公开支持或标准接口，适用条件满足后可推荐。🟡 存在授权、隐私、能力或接口稳定性问题，仅在用途允许且用户知情时选择。🔴 明令限制、已停用且有绕过风险或高风险凭证滥用。**适配**同时考虑后台使用资格、4K–12K 输入、结构化输出与整次完成延迟。复杂度为共享基础设施后的 Node.js / TS 增量估算。

| 通道 | 接入机制 | 合作 | 风险与依据 | 适配度与瓶颈 | TS | 决策 |
|---|---|---|---|---|---|---|
| OpenAI Platform | API key · Responses | 否 | 🟢 项目账单 | 高，严格 schema | 低 | P0 |
| ChatGPT SIWC 开源本机 | OAuth PKCE · Responses | 否 | 🟢 用户明确授予用量 | 高，流式预览限制需适配 | 中 | P0 |
| ChatGPT 收费或托管分发 | SIWC 申请 | 是 | 🟡 需确认准入 | 待批 | 高 | 暂缓 |
| 沿用其他客户端的 Codex OAuth | PKCE 或设备码、产品端点 | 是＊ | 🟡 无通用复刻授权 | 低，内部接口变化 | 高 | 不做 |
| Codex exec | 官方 CLI 托管 | 否 | 🟢 复用自身登录 | 中，schema 好，冷启动 | 中 | P1 |
| Codex app-server | 官方 CLI · stdio RPC | 否 | 🟢 官方运行时 | 中，常驻、会话管理 | 高 | P1 按需 |
| Copilot CLI / SDK | 官方托管或自有 OAuth / PAT | 否 | 🟢 席位与组织策略 | 中，Agent 事件和额度 | 高 | P1 |
| Copilot 内部直连或旧换票 | Device Flow 加内部接口 | 是＊ | 🟡 兼容性与客户端授权 | 低，租户和模型路由复杂 | 高 | 不做 |
| VS Code 宿主模型 | 编辑器授权 | 否 | 🟢 用户主动授权 | 低，宿主依赖 | 中 | 仅手动 |
| Gemini API 付费 | API key · Chat | 否 | 🟢 官方兼容 | 高，验证 schema 子集 | 低 | P0 |
| Gemini API 免费 | API key · Chat | 否 | 🟡 数据用途、限额 | 中，仅适用数据 | 低 | P0 自选 |
| Google AI Pro / Ultra 开发者抵扣 | 领取后项目 key / ADC | 否 | 🟢 指定账单与 SKU | 高，留意超额 | 低 | P0 提示 |
| Gemini CLI 有效企业或开发身份 | 官方 CLI 托管 | 否 | 🟢 限适用账户 | 低，进程开销 | 中 | 提示 |
| Gemini CLI 旧个人登录 | Google OAuth | 否 | 🟡 通道已退役 | 无，无法恢复权益 | 高 | 不做 |
| Antigravity 原版子 Agent | 官方 CLI / ACP | 否 | 🟢 限获准运行时用途 | 低，不能作推理代理 | 高 | 仅提示 |
| Antigravity 外借 OAuth 或代理 | 导入令牌或包装推理 | 是＊ | 🔴 条款明禁 | 无 | 高 | 禁用 |
| Claude API 与套餐月度抵扣 | API key · Messages | 否 | 🟢 组织直接计费 | 高，选支持 schema 的模型 | 低 | P0 |
| Claude Code 原版 | 官方 CLI 托管 | 否 | 🟢 须满足原版和商业条款 | 中，启动与权限隔离 | 中 | P1 评审 |
| Claude linked billing | 官方账单关联 | 是＊ | 🟡 测试版、策略不继承 | 低，服务端要求 | 高 | 暂缓 |
| Claude OAuth、setup-token 转 API | 第三方导入或代理 | 是＊ | 🔴 禁止代用 | 无 | 高 | 禁用 |
| OpenRouter 付费与 BYOK | API key · Chat | 否 | 🟢 明确上游与费用 | 高，固定兼容模型 | 低 | P0 |
| OpenRouter 浏览器领 key | OAuth PKCE | 否 | 🟢 官方密钥授权 | 高，减少粘贴 | 中 | P1 |
| OpenRouter 免费模型 | API key · :free | 否 | 🟡 上游与限速 | 中，稳定性待测 | 低 | P0 自选 |
| OpenCode Zen / Console | API key · 按模型选协议 | 否 | 🟢 公开推理 API | 高，核对模型家族 | 低 | P0 |
| OpenCode 免费模型 | Console Chat | 否 | 🟡 供应、数据策略 | 中，避免自动切费 | 低 | P0 自选 |
| OpenCode Go | 套餐 key · Go 路径 | 否 | 🟢 明示应用可调用 | 高，核对超额设置 | 低 | P0 |
| DeepSeek 开放平台 | API key · Chat | 否 | 🟢 官方 API | 中，空白与 JSON 校验 | 低 | P0 |
| GLM 国内 / Z.AI 标准 | API key · Chat | 否 | 🟢 分区按量 | 中，测 schema | 低 | P0 |
| Z.AI 国际 Coding Plan | 套餐 key | 是＊ | 🔴 限支持产品，未确认本项目 | 无 | 低 | 禁用 |
| 智谱国内 Coding Plan | 套餐 key | 是＊ | 🟡 未证实后台资格 | 低 | 低 | 仅提示 |
| MiniMax 标准 | API key · Messages / Chat | 否 | 🟢 按量账户 | 中，检查推理块 | 低 | P0 |
| MiniMax Token / M Plan | 套餐 key 或门户 OAuth | 是＊ | 🟡 交互定位、地区差异 | 低，无法确认后台范围 | 中 | 仅提示 |
| Moonshot 开放平台 | API key · Chat | 否 | 🟢 通用 API | 中，按模型测试 | 低 | P0 |
| Kimi Code | 会员 key | 是＊ | 🔴 仅交互 | 无 | 低 | 禁用 |
| 百炼 Standard | API key · Chat | 否 | 🟢 分区平台额度 | 高，核验具体模型 | 低 | P0 |
| 百炼 Coding / Token Plan | 套餐 key | 是＊ | 🔴 禁后台自动化 | 无 | 低 | 禁用 |
| 火山方舟通用 | API key · Chat | 否 | 🟢 通用接入点 | 高，部署名与能力 | 低 | P0 |
| 方舟 Coding / Agent Plan 文本 | 专用 key | 是＊ | 🔴 限定工具和 API 使用 | 无 | 低 | 禁用 |
| Groq、Mistral、xAI 等 | 兼容 API key | 否 | 🟢 官方支持的兼容面 | 中，按模型选择 | 低 | P0 通用 |
| 企业代理或聚合网关 | 组织 key · 兼容 HTTP | 否 | 🟢 须经组织许可 | 高，核对转发边界 | 低 | P0 通用 |
| Bedrock | 兼容 key 或 IAM / SigV4 | 否 | 🟢 组织云权限 | 中，模型覆盖、签名 | 高 | P1 身份 |
| Vertex AI | ADC · 短期 OAuth | 否 | 🟢 项目 IAM | 高，需续期 | 中 | P1 身份 |
| Azure OpenAI / Foundry | API key 或 Entra ID | 否 | 🟢 资源授权 | 高，部署级验证 | 中 | P0 key / P1 身份 |
| Ollama | 本地 HTTP | 否 | 🟢 仅本地权重 | 中，显存与窗口 | 低 | P0 |
| LM Studio | 本地 HTTP / token | 否 | 🟢 仅本地服务 | 高，支持 schema 时 | 低 | P0 |
| llama.cpp | 本地 HTTP | 否 | 🟢 检查模型许可 | 中，CPU 预填充 | 低 | P0 |
| vLLM | 本地或自托管 HTTP | 否 | 🟢 自有或获准服务 | 高，检查解码器 | 低 | P0 |

## 5. Context Agent 的最小落地方案

### 5.1 一个操作，三个协议

遵循[现有架构](../design/context-agent-architecture.md)的前台只取 ready 包、后台单项目串行、全局并发 1–2、每次空上下文。模型返回短 JSON，校验后由本地逻辑写入 Markdown 和 SQLite。前台 Hook 不发网络请求、不等待授权、不启动模型。

**ModelProvider 只暴露一次结构化生成**。输入包含任务指令、裁剪后的证据、输出 schema、截止时间和取消信号。输出包含已验证对象、实际模型、可选用量和耗时，或明确的失败类别。不要向业务层暴露 SDK 会话、流式事件、令牌或工具调用。发现模型、连接测试、授权管理独立于热路径。

| 协议 | 首期覆盖 | 输出约束与结束条件 |
|---|---|---|
| OpenAI Chat Completions | 多数兼容平台、本地服务、Gemini 兼容接口 | 优先 response_format.json_schema，退至 json_object 时仍需本地验证。检查 finish_reason、空白和拒绝 |
| OpenAI Responses | OpenAI API、SIWC、匹配的网关 | 使用 text.format，按凭证类型过滤字段。流式等待完成事件，区分 failed、incomplete、refusal，不拼接推理内容 |
| Anthropic Messages | 原生 Claude 及明确兼容的部署 | [output_config.format](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)按模型开启，只取最终文本并检查 stop_reason；兼容服务不得假定具备原生能力 |

独立保存**路由配置**（协议、规范化地址、模型或部署、区域、凭证引用、计费来源、数据边界）与**能力记录**（上下文、schema / JSON / 普通文本、必需流式、支持字段）。以端点、模型、协议、账号与版本作为探测缓存键。预设只描述配置差异。凭证解析只负责提供匹配目标的请求头或签名，首期支持本地无认证、key 引用、SIWC。云签名与官方 CLI 执行器按需加载。三协议覆盖是设计目标，未按用户流量测得 90% 覆盖率。

### 5.2 用户最少需要做什么

1. **本地**。用户选择本地后，仅检查指定地址或约定回环服务，列出已加载且能容纳输入的模型。明确确认推理在本机，不把本地代理误判为离线模型。服务未启动时给出对应启动指引。
2. **已有订阅**。ChatGPT 打开官方授权页。Claude、Google 用户先查看是否可领取开发者额度，再选择已关联项目的 key。Go 选择套餐专用端点。Copilot 提示可用的官方 SDK 路线。显示工作区和扣费主体，允许撤销并暂停后台任务。
3. **已有 key**。提供厂商、地区、凭证引用、模型四项；自定义地址需显式输入。优先复用用户选中的环境变量名，如 OPENAI_API_KEY、ANTHROPIC_API_KEY、GEMINI_API_KEY、OPENROUTER_API_KEY、DEEPSEEK_API_KEY、OPENCODE_API_KEY。不要扫描其他工具的令牌库。同一 key 可能跨多个计费路由，不以模型名或 key 前缀推断套餐。
4. **测试并启用**。展示目标域名、上游、额度类型及可能的最低试调用费用。以合成输入验证权限和 schema，模型列表成功不足以判定。再由用户按项目开启后台整理。发现限制型套餐地址时解释原因并链接通用 API，不自动把同一密钥发送到另一端点。

### 5.3 稳定 JSON、延迟与费用验证

- **输入**。按实际 tokenizer 估算指令、证据、schema、输出及推理余量。以 16K 作为候选窗口初筛，12K 加开销超限时改选更大窗口或在本地按证据优先级裁剪，保留用户原话来源。测试本地服务实际加载窗口，防止静默截断。
- **输出**。统一使用浅层对象、必填字段、有限枚举和禁止额外字段的可移植子集。对每次结果执行 JSON 解析、schema 和语义校验。例如 decision 必须引用本轮提供的真实 user_input 标识。拒绝、截断、空串、未知证据或无效 JSON 不写库，不把思维过程当正文。仅普通文本的模型默认不承担自动落盘。
- **恢复**。在同一预算内允许一次短暂网络故障重试或一次格式纠正。429 尊重 Retry-After，超过截止时间则推迟。401 仅由凭证所有者续期一次，403、余额不足和政策限制直接暂停。结果未知的超时请求可能已计费，避免重复提交。按事件范围与任务版本去重，失败保留上次有效结果和待整理标记。
- **性能验收建议**。用相同的中英文合成事件分别构造 4K、8K、12K 三档，每档先跑 10 次筛选，候选上线前经预算确认扩至每档 100 次；分冷启动、热请求、并发 1 / 2 记录。采集排队、首字、完成并通过校验的 p50/p95、首轮 schema 通过率、语义正确率、429、重试及每个成功任务的费用。建议首轮结构通过率至少 99%，非法写入为零。在同一隐私与预算约束下按 12K 热请求完成 p95 排序。延迟门槛由实际事件间隔确定，以上为建议实验，未执行。
- **安全与隐私**。本地优先仍需明确云推理会发送片段。过滤密钥、个人信息与禁止外发文件，默认关闭原文日志。密钥使用系统凭据库或外部环境引用，按 profile 串行刷新并原子替换。OAuth 回调仅绑定回环，验证 state、nonce 和 PKCE。按 origin 绑定凭证，禁止跨域携带授权头或由仓库文本改写地址。接入代理时核查其上游、训练、保留与地域。预算未知显示未知，禁止静默跨账户、跨区域、免费转付费或本地转云。

### 5.4 排期与停止线

| 批次 | 交付边界 | 进入下一步的条件 |
|---|---|---|
| P0 | 三种 HTTP 协议、通用 key 和本地回环、SIWC 可选登录、额度领取引导、同源试连、schema 校验和失败停写 | 在真实授权环境通过三档测试，能解释每笔费用与数据流向。兼容预设通过测试才标为已验证 |
| P1 | 先做 OpenRouter PKCE、云 SDK 身份与 Copilot SDK。对有明确需求的 CLI 用户先验证 codex exec，只有进程开销显著时再引入 app-server。Claude 原版路径单独审查 | 能证明官方授权、隔离工具、稳定取消和 12K 完成时延可接受。若现有兼容层满足需要，不增新 SDK |
| 不做或仅提示 | Cookie、OAuth 文件搬运、借用他人客户端身份、私有换票代理、假冒工具、自动轮换账户绕额度、限制交互的 Coding Plan 后台调用 | 有新公开授权或书面许可后重新评审。复核发行形态、地区、账户、用途和条款日期，不能仅凭社区请求成功改级 |

**维护入口**。每次发布登录功能前，复核上述厂商条款、官方客户端接入指南和固定源码对应的最新变更。记录验证日期、实际账户类型、允许用途、请求协议、付费回退和禁用方式。条款不清时保留标准平台 API 与本机模型入口。
