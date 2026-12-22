# CI/CD 与 Review 流程

GitHub `ytwl1013/uniclife-keycabinet-app` 是权威主仓库，负责日常开发、Pull Request、CI 和生产发布。自建 GitLab 仓库只作为备份与历史流程保留，不再作为日常合并入口。

## 分支职责

- `main`：生产发布分支，仅接受来自 `dev` 的 GitHub Pull Request；合并后触发 Render。
- `dev`：日常集成分支，仅接受功能分支或 `ltdev` 的 GitHub Pull Request。
- `feat/*`、`fix/*`、`ltdev`：实现分支，可以直接推送到 GitHub，但必须通过 Pull Request 才能进入 `dev`。

`dev` 和 `main` 都禁止直接推送。紧急修复从 `main` 创建 `fix/*`，通过 Pull Request 合入 `main` 后，还必须再通过 Pull Request 同步回 `dev`。

## GitHub Actions

`.github/workflows/ci.yml` 在以下事件运行：

- 面向 `dev` 或 `main` 的 Pull Request。
- 推送到 `dev` 或 `main`，用于验证最终合并提交并给 Render 提供检查结果。

唯一必需 Job 名为 `check`，它执行：

- 检查 `AGENTS.md`、`README.md` 和禁止提交的密钥类文件。
- 使用仓库声明的 pnpm 版本和 Node.js 24 安装锁定依赖。
- 运行 `node --test scripts/check-ota.test.mjs` 检查 OTA 发布规则。
- 先构建 `@uniclife/shared`，再运行 `pnpm check`，覆盖 lint、TypeScript 类型检查和测试。

在 GitHub 的 Branch protection 或 Ruleset 中为 `dev`、`main` 配置：

- Require a pull request before merging。
- Require status checks to pass，选择 `CI / check`。
- Require branches to be up to date before merging。
- 禁止绕过规则直接推送；如仓库协作人数允许，至少要求 1 次审核。

## Android Release 与 EAS Update

`.github/workflows/android-release.yml` 只响应 `android-vX.Y.Z` 标签（也支持手动
输入已有标签）。它校验标签与 `frontend/app.json` 的 `expo.version` 一致，调用
EAS `apk` profile 生成签名 release APK，并将文件以固定名称
`uniclife-android.apk` 上传到 GitHub Release。打印的二维码不直接指向该文件，
而是指向本仓库的 GitHub Pages 下载页（`https://uflow1013.github.io/uniclife-keycabinet-app/`），
下载页的 Android 按钮再指向 `releases/latest/download/uniclife-android.apk`，因此二维码
不需要随着版本更换，下载页也可以随时补充说明。

`.github/workflows/pages.yml` 只构建并发布 `site/` 目录生成的下载页：`site/**` 的改动合并
到 `main` 后自动部署，也可手动触发。仓库 Pages 设置必须选择 **GitHub Actions** 作为 Source，
不得选择“从分支部署”，否则整个仓库（含 `docs/` 与其中的 `.ipa`）都会被发布。

### OTA 发布检查

在 GitHub Actions 手动运行 `Publish EAS Update`。选择目标平台 `all`、`ios` 或 `android`，
填写安装包版本 `runtime` 和更新说明 `message`。默认勾选 `verify_only`，仅检查 CI、环境、通道与原生兼容性，不上传更新。确认发布时取消勾选，工作流会重新执行检查。工作流只接受对应分支上最新且已通过
`CI` 的提交。同一通道串行发布，分支与通道不匹配时会跳过整个任务。

| Git 分支 | GitHub Environment | EAS 环境、通道和分支 | 覆盖范围 |
| --- | --- | --- | --- |
| `dev` | `ota-preview` | `preview` | 100% 内测设备 |
| `main` | `ota-production` | `production` | `rollout` 为 1 至 100 的整数，默认 5% |

首次发布前检查以下外部配置。

1. 在 GitHub Settings → Environments 中分别限制部署分支，给生产环境配置审批人。OTA
   仅在调用 EAS 的步骤引用 `EXPO_TOKEN`。可在对应 GitHub 环境中配置同名、最小权限的
   Secret，仓库级同名 Secret 仍可供现有 Android APK 流程使用。环境审批规则需在 GitHub 单独启用。
2. 在 EAS 中为 `preview` 配置测试 API 变量并构建同通道的内测安装包。两个环境都需设置
   `EXPO_PUBLIC_APP_ENV` 及对应 API 地址。生产使用 `pro` 和 HTTPS 的
   `EXPO_PUBLIC_API_BASE_URL_PRO`，内测可以用 `dev` 和 `EXPO_PUBLIC_API_BASE_URL_DEV`。
   变量必须允许 EAS CLI 在发布时读取，缺失时任务会终止。
3. 确认每个通道只关联同名 EAS 分支。每次发布都检查生产映射，内测发布还会检查
   preview 映射。分支分流、暂停或未配置通道时均停止。灰度使用单次更新的
   [百分比发布](https://docs.expo.dev/eas-update/rollouts/)，不改变通道映射。

工作流先构建共享契约，再使用所选 EAS 环境解析 Expo 配置，逐平台对比
`expo/fingerprint` 生成的原生指纹。`scripts/check-ota.mjs` 保存按安装包版本审核的指纹。
当前 1.1.2 基于 Android 15 和 iOS 16–18 的 EAS 构建记录。提交 `0cb195e` 到
`86701e2` 的原生配置只改了启动图，因此也允许这两个快照各自的指纹，旧包启动图仍保持原样。
只要有一端不匹配，整个发布就会终止。新版原生包发布后，先对照 EAS 成功构建的
`fingerprint.hash`、平台、版本及源码提交，经 PR 补充该版本目标平台的基线。
原生接口不兼容时必须提升安装包版本，不能将新指纹追加到旧版白名单。

在仓库根目录运行 `node --test scripts/check-ota.test.mjs` 验证规则。GitHub Actions
摘要记录提交、目标通道、版本、首批百分比、各平台更新 ID 和更新组 ID。扩量前结合
EAS 更新指标和真机验证结果检查启动、扫码、借还及断网后的同步情况。操作步骤见
[版本更新与发布流程](release-process.md)。

APK、二维码和首次发布步骤见 [`docs/download-qr/README.md`](download-qr/README.md)。

## Render 发布门禁

`render.yaml` 连接 GitHub `main`，`autoDeployTrigger` 设置为 `checksPass`。因此生产后端只在 `main` 的 GitHub 检查全部通过后部署；`dev` 或功能分支的提交不会直接发布。

[Admin 部署模板](../deploy/render-admin.yaml) 使用同一 GitHub 仓库、`main` 和 `checksPass`，在 API 所在的 Production 环境独立运行。Admin 只跟踪 `admin/**`、`shared/**`、根目录的 package.json 和 pnpm 工作区文件，以及自身模板。API 保留根模板的路径过滤。直接创建的服务需要在 Render Settings 核对分支、检查门禁及路径过滤，修改仓库中的模板不会自动更新这类服务。

Admin 构建只涉及 shared 和 admin，启动后通过 `/api/health` 检查配置。仅 API 的 Build Command 构建后端并运行数据库迁移。当前免费 Web Service 不支持 Pre-Deploy Command；升级付费方案后应把迁移移动到 `preDeployCommand`。

## GitLab 备份

本地远端命名固定为：

```text
origin  GitHub 主仓库
gitlab  自建 GitLab 备份仓库
```

GitLab 不再接收独立实现改动。人工备份只更新专用分支，避免和原有受保护的 `dev`、`main` 发生冲突：

```bash
git fetch origin --prune
git push gitlab \
  origin/main:refs/heads/backup/github-main \
  origin/dev:refs/heads/backup/github-dev
```

不要使用 `--force`。如果希望完全自动化，可在 GitLab 配置从 GitHub 到 GitLab 的单向 Pull Mirror，并确保 GitHub 始终是唯一写入源。

## 原 GitLab Review Bot

历史 GitLab Merge Request 的 LAN Review Bot 地址仍为：

```text
http://192.168.50.18:8797/gitlab/webhook
```

Webhook Secret 和 GitLab Bot Token 只保存在 Bot 运行环境中，不进入仓库。该 Bot 与 `.gitlab-ci.yml` 仅用于历史 Merge Request 或灾备演练，不是 GitHub 主流程或 Render 生产发布的门禁。

## 运维检查

- GitHub 默认分支为 `main`，`dev` 和 `main` 的 Ruleset 已启用。
- GitHub Pull Request 能看到并通过 `CI / check`。
- Render 连接 GitHub `main`，Auto-Deploy 为 **After CI Checks Pass**。
- Render 的 `DATABASE_URL` 使用现有数据库的 Internal Database URL，且未写入仓库。
- GitLab `backup/github-main` 和 `backup/github-dev` 能按需快进更新。

不得提交生产密钥、Webhook Secret、GitHub/GitLab Token、设备密钥、数据库密码、Cookie、私钥或真实 `.env` 文件。

## iOS TestFlight 构建与提交

移动端使用 `frontend/eas.json` 的 production profile 生成 App Store 签名的测试包，
由 EAS 自动递增构建号并向配置的 UnicLife App Store Connect 应用提交。
`ascAppId` 只标识提交目标，签名及 API Key 由 EAS 凭据服务提供。
具体命令及提交失败后的复用构建流程见 [部署说明](deployment/README.md#ios-testflight-更新)。
TestFlight 上传不代表 Apple 外部测试审核通过；先验证内部测试，再处理外部审核。
移动端实现改动仍通过 GitHub PR 合入 `dev`，生产发布仍遵循 `dev -> main` PR 流程。

Android 直接安装测试使用 `frontend/eas.json` 的 `apk` profile，继承 production
环境并生成 release APK；仅执行 EAS Build，不触发 Google Play 提交。下载及更新
说明见 [部署说明](deployment/README.md#android-apk-直接安装包)。
