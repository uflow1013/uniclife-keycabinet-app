# AGENTS.md

本文件是 Codex 和其他自动化 Agent 在 `uniclife-keycabinet-app` 仓库工作的强制规则。执行任何改动前必须先阅读本文件和 `README.md`。

本仓库当前处于初始化规划阶段。下文中的目录结构是单仓库前后端分类规划，暂不代表这些目录已经创建。

## 仓库边界

- 本仓库采用单仓库模式，统一维护钥匙柜应用的前端、后端、共享契约、文档、部署模板和自动化脚本。
- 前端只负责用户界面、交互状态、前端路由、请求封装和展示逻辑。
- 后端只负责业务 API、权限模型、审计日志、设备/钥匙柜集成、数据持久化和后台任务。
- 前端不得直接访问数据库、设备、钥匙柜硬件、内部运维接口或第三方密钥服务。
- 后端不得实现前端页面，不得将展示状态写入业务核心逻辑。
- 共享代码只能放稳定类型、接口契约、校验 schema 和跨端常量，不能放业务运行时状态。
- 本仓库不得保存生产密钥、设备密钥、门禁凭据、数据库密码、Token、Cookie、私钥或真实 `.env`。

## 目录规划

以下目录为规划约定。新增目录前必须确认职责边界清晰，并同步更新本文件或 `README.md`。

```text
frontend/         前端应用代码
admin/            Next.js 管理后台、服务端管理会话和后端管理 API 代理
backend/          后端 API、业务服务、数据访问和集成代码
shared/           前后端共享类型、接口契约、校验 schema 和常量
docs/             产品、接口、数据库、权限、部署和运维文档
scripts/          本地开发、检查、生成、迁移和维护脚本
deploy/           Docker、Nginx、CI/CD、环境模板和部署说明
tests/            跨端到端测试、契约测试和集成测试
```

### Frontend 规划

前端目录建议按职责拆分：

```text
frontend/src/app/          Expo Router 页面、布局和全局 providers
frontend/src/features/     业务功能模块及较大业务组件
frontend/src/components/   可复用 UI 组件
frontend/src/api/          请求客户端、接口封装、错误归一化
frontend/src/stores/       前端状态管理
frontend/src/styles/       全局样式、主题和设计变量
frontend/tests/            前端单测、组件测试和页面流程测试
```

前端规则：

- 页面实现直接放在 `frontend/src/app` 的对应路由文件中；该目录不得放置非路由 helper、hook、数据或工具文件。
- 较大的业务组件放在 `frontend/src/features/<domain>/components`，共享 UI 组件放在 `frontend/src/components/ui`。
- Stack 和 Tab 的页面选项统一在最近的 `_layout.tsx` 注册，不得再创建与文件路由重复的独立路由注册表。
- 所有后端调用必须通过 `frontend/src/api` 的统一请求层。
- 页面必须处理加载、空数据、异常、权限不足和会话过期状态。
- 涉及钥匙领取、归还、盘点、授权、异常开柜等关键动作时，前端必须展示明确的确认、结果和失败原因。
- 前端不得硬编码真实 API 地址、账号、Token、设备编号或人员信息。
- 修改后端接口字段前必须先更新共享契约和接口文档。

### Backend 规划

后端目录建议按业务边界拆分：

```text
backend/src/app/              应用启动、路由注册、中间件
backend/src/modules/auth/     登录、会话、权限、角色
backend/src/modules/users/    用户、组织、人员映射
backend/src/modules/cabinets/ 钥匙柜、柜门、设备状态
backend/src/modules/keys/     钥匙、钥匙位置、钥匙状态
backend/src/modules/records/  领取、归还、借用、盘点、异常记录
backend/src/modules/audit/    审计日志、操作追踪、风险事件
backend/src/integrations/     设备、OA、通知、第三方系统适配
backend/src/common/           通用错误、日志、校验、工具
backend/src/db/               数据模型、迁移、种子数据
backend/tests/                后端单测、集成测试和契约测试
```

### Admin 规划

`admin/` 是独立 Next.js workspace，只负责管理界面、管理员 Web 会话和服务端 API 转发。浏览器端不得持有 `ADMIN_API_TOKEN`、数据库连接或其他后端管理凭据；全局用户、审计数据和状态写操作必须由 `backend/src/modules/admin` 提供并在后端执行权限校验与审计。

管理员初始账号只允许通过被 Git 忽略的环境文件或部署平台 Secret 注入。仓库只能提交 `.env.example` 中的变量名与占位格式，不得提供可直接用于部署的默认密码、哈希或会话密钥。

后端规则：

- API 路径推荐使用 `/api/v1/模块/资源`。
- API 返回格式必须稳定，推荐保持 `{ code, message, data }`。
- 所有写操作必须做身份认证、权限校验、参数校验和审计记录。
- 钥匙领取、归还、强制开柜、异常处理、权限变更等高风险动作必须可追踪，并记录操作者、时间、对象、结果和失败原因。
- 设备集成必须通过 `integrations` 或 adapter 封装，业务模块不得直接散落硬件协议细节。
- 外部系统调用必须设置超时、重试边界、失败日志和幂等策略。
- 数据库结构变更必须包含迁移说明、回滚策略和兼容影响。

## Shared 契约规则

- 前后端共享字段、枚举、状态码、权限码和请求/响应 schema 应进入 `shared/`。
- `shared/` 不得依赖前端 UI 框架或后端运行时框架。
- 接口字段变更必须同时更新 `shared/`、接口文档和相关测试。
- 删除字段或改变语义前必须确认没有调用方依赖。

## 安全规则

- 禁止提交 `.env`、`.env.local`、生产配置、数据库密码、API Key、Token、Cookie、私钥、证书或设备密钥。
- `.env.example` 只能声明变量名、用途和示例格式，不能包含真实值。
- 日志不得输出密码、Token、身份证件号、手机号、门禁凭据、设备密钥或完整个人敏感信息。
- 权限判断必须在后端执行，前端隐藏按钮不能替代后端权限校验。
- 审计日志必须能支撑关键动作追责，但不得记录不必要的敏感明文。

## CI/CD 与 PR 规则

- GitHub 是权威主仓库，本地远端名为 `origin`；自建 GitLab 仅作备份，本地远端名为 `gitlab`。
- `dev` 是日常集成分支，`main` 是生产发布分支。所有实现改动必须通过 GitHub Pull Request 合入 `dev`，发布必须通过 `dev -> main` Pull Request 完成。
- 禁止直接推送到 `dev` 或 `main`，也禁止绕过 GitHub 审核与 Actions 检查直接合并。
- GitHub Actions 必须在 `dev`、`main` 的 Pull Request 和推送上运行仓库规范检查、lint、类型检查和测试；检查失败不得合并。
- Render 只跟踪 GitHub `main`，并在 GitHub 检查全部通过后部署。不得把日常开发分支直接连接生产服务。
- GitLab 不接收独立实现改动，不允许形成与 GitHub 不同的提交历史。人工备份使用 `backup/github-main` 和 `backup/github-dev`，或配置从 GitHub 拉取的单向镜像。
- 原 GitLab Codex review bot 和 GitLab CI 仅保留给历史 GitLab Merge Request 或灾备演练，不能替代 GitHub 主流程的审核与检查。
- 修改 CI/CD、分支保护、webhook、review bot 或合并策略时，必须同步更新 `docs/ci-cd-review-bot.md`。

## 移动端发布规则

- 每次发布测试版或正式版前，必须先判断能否通过 EAS Update 热更新（OTA）。能满足发布目标时，优先热更新，不要先升级版本号或启动打包。
- 对照目标安装包核查原生兼容性、平台、更新通道和 `runtimeVersion`，确认更新只覆盖预期用户。当前采用 `appVersion` 策略，热更新时保持 `expo.version` 与目标安装包一致。
- 热更新默认同时覆盖 iOS 和 Android。分别核对 TestFlight 或 App Store 安装包与 GitHub Release 实际提供的 APK，不能仅凭仓库版本号或内部测试包判断兼容性。
- 发布前在 `frontend/` 分别运行 `pnpm exec jest --preset=jest-expo/ios --runInBand --no-watchman` 和 `pnpm exec jest --preset=jest-expo/android --runInBand --no-watchman`，并在两端模拟器或真机上验证本次改动的关键流程。两端测试和生产环境导出均通过后，从同一份已通过检查的 `main` 提交一次性推送双端更新（`--platform all`）。
- 发布后分别按两端安装包的通道和运行时请求更新，确认都能获取本次更新。若某端版本不兼容、验证失败或未收到更新，说明原因并处理，不能静默跳过该端或将单端发布视为双端完成。用户明确指定只发布一端时按指定范围执行。
- 仅修改页面、业务逻辑、文案或静态资源时，通常可热更新。若需要变更原生模块、系统权限、原生 SDK 或安装包版本号，先说明原因再重新打包。
- 确需 iOS 原生打包时，按 Apple 和 Expo 官方文档核对 Xcode、iOS SDK 和 Expo SDK 的最新稳定版。使用相互兼容且符合 Apple 提交要求的最新稳定版，核实 EAS 构建镜像和实际产物中的版本。
- 升级原生依赖后使用新的应用版本隔离旧包的热更新，完成兼容性测试并核对新包已内置此前发布的功能。新包发布后继续优先使用 OTA，无需为每次热更新升级工具链。

## 文档规则

- 新增业务模块必须补充模块说明、核心流程、接口契约和权限说明。
- 新增接口必须补充请求、响应、错误码、权限要求和示例。
- 新增数据库表或关键字段必须补充用途、索引、约束和迁移策略。
- 修改部署或环境变量必须同步更新部署文档和 `.env.example`。

## 验证要求

- 前端变更至少运行相关 lint、类型检查、单测、组件测试或构建命令。
- 后端变更至少运行相关单测、接口测试、迁移检查或集成测试。
- 跨前后端契约变更必须验证前端类型、后端接口和共享 schema 一致。
- 无法运行验证时，必须在 MR 中说明原因、影响范围和残余风险。

## Review 重点

- 是否清晰遵守前端、后端、共享契约的边界。
- 是否影响钥匙、钥匙柜、人员、权限或审计等核心业务数据。
- 是否存在越权、漏审计、重复提交、并发冲突或数据不一致风险。
- 是否提交了密钥、真实环境配置、敏感日志或个人敏感信息。
- 是否补充必要文档、测试和迁移说明。
- 是否能在权限不足、设备离线、网络异常、重复请求和部分失败场景下给出明确结果。
