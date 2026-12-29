# CI/CD 与 Review 流程

GitHub `uflow1013/uniclife-keycabinet-app` 是权威主仓库，负责日常开发、Pull Request、CI 和生产发布。自建 GitLab 仓库只作为备份与历史流程保留，不再作为日常合并入口。

## 分支职责

- `main`：生产发布分支，仅接受来自 `dev` 的 GitHub Pull Request；合并后触发 Render。
- `dev`：日常集成分支，仅接受功能分支或 `ltdev` 的 GitHub Pull Request。
- `feat/*`、`fix/*`、`ltdev`：实现分支，可以直接推送到 GitHub，但必须通过 Pull Request 才能进入 `dev`。

仓库约定禁止直接推送 `dev` 和 `main`。紧急修复也通过 PR 先合入 `dev`，再从 `dev` 向 `main` 发起发布 PR。GitHub 只对 `main` 强制执行下列分支规则，`dev` 仍按团队流程执行。合并发布 PR 前需核对来源为本仓库的 `dev`，当前 CI 没有校验来源分支。

## GitHub Actions

`.github/workflows/ci.yml` 在以下事件运行：

- 面向 `dev` 或 `main` 的 Pull Request。
- 推送到 `dev` 或 `main`，用于验证最终合并提交并给 Render 提供检查结果。

唯一必需 Job 名为 `check`，它执行：

- 检查 `AGENTS.md`、`README.md` 和禁止提交的密钥类文件。
- 使用仓库声明的 pnpm 版本和 Node.js 24 安装锁定依赖。
- 运行 `pnpm check`，覆盖 lint、TypeScript 类型检查和测试。

## GitHub 保护规则

[Protect main](https://github.com/uflow1013/uniclife-keycabinet-app/rules/30687401) 只匹配 `refs/heads/main`。规则已启用，绕过名单为空。

- 必须通过 PR 合并，禁止强推和删除。必需批准人数为 0，不要求额外审批，也不会自动合并。
- 必需检查为 GitHub Actions 提供的 `check`（PR 中显示为 `CI / check`）。合并前来源分支必须包含最新的 `main` 提交。
- 如果发布 PR 提示 `dev` 落后，从最新 `dev` 创建同步分支，合入最新 `main` 后向 `dev` 提 PR。选择 **Create a merge commit** 保留提交历史，等待发布 PR 重新检查。即使文件内容相同，也要核对提交历史。

[Protect release tags](https://github.com/uflow1013/uniclife-keycabinet-app/rules/30687404) 匹配 `android-v*` 和 `ios-v*`，包括带构建号的 iOS 标签。允许创建，禁止更新、强推和删除，绕过名单为空。`v*-rc.*` 测试标签未纳入。规则仅保护标签指向的提交，Release 说明和 APK 附件仍可由有权限的发布流程更新。

## Codex 自动代码审查

[本仓库的 Codex 设置](https://chatgpt.com/settings/code-review/repositories/github-1354546870)已开启自动审查，范围为「所有 PR」，触发时机为「打开 PR 时」。此设置覆盖个人偏好，包含向 `dev` 提交的开发 PR 和向 `main` 提交的发布 PR。

后续推送不会逐次触发审查。需要复查时，在 GitHub PR 下评论 `@codex review`。合并前检查最新提交和审查意见。自动审查不会代替 GitHub 的 Approve 或自动合并，`main` 仍要求 `CI / check` 通过。

## Android Release 与 EAS Update

`.github/workflows/android-release.yml` 只响应 `android-vX.Y.Z` 标签（也支持手动
输入已有标签）。它校验标签与 `frontend/app.json` 的 `expo.version` 一致，调用
EAS `apk` profile 生成签名 release APK。上传前检查 APK 的包名、有效签名及证书的
SHA-256 指纹，并要求 `versionCode` 大于最近一次发布的正式 `uniclife-android.apk`。
同一标签已发布的 APK 也参与比较。校验失败、无法读取发布记录或无法检查上一个 APK
都会停止上传。首次发布时校验包名和签名。各标签的工作流统一排队执行，避免并发发布
使用同一个旧版本号作为比较基准。

预期包名和允许的公开证书指纹位于
[.github/android-release.json](../.github/android-release.json)。发布检查使用工作流提交
中的配置，便于手动构建较早的标签时继续检查。配置变更按 `dev`、`main` 的 PR 流程合入。

通过检查的文件以固定名称 `uniclife-android.apk` 上传到 GitHub Release。打印的二维码不直接指向该文件，
而是指向本仓库的 GitHub Pages 下载页（`https://uflow1013.github.io/uniclife-keycabinet-app/`），
下载页的 Android 按钮再指向 `releases/latest/download/uniclife-android.apk`，因此二维码
不需要随着版本更换，下载页也可以随时补充说明。

`.github/workflows/pages.yml` 只构建并发布 `site/` 目录生成的下载页：`site/**` 的改动合并
到 `main` 后自动部署，也可手动触发。仓库 Pages 设置必须选择 **GitHub Actions** 作为 Source，
不得选择“从分支部署”，否则整个仓库（含 `docs/` 与其中的 `.ipa`）都会被发布。

`.github/workflows/eas-update.yml` 是手动触发的 production OTA 发布流程。它向
EAS `production` channel 发布 JavaScript 和资源更新；已安装的 release APK 会在
启动时自动检查并在下次启动应用。两个工作流都需要仓库 Secret `EXPO_TOKEN`，该
Secret 只配置在 GitHub Actions 中，不得提交到仓库。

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

- GitHub 默认分支为 `main`。在 [Rulesets](https://github.com/uflow1013/uniclife-keycabinet-app/settings/rules) 确认 `Protect main` 与 `Protect release tags` 均为 Active，且没有匹配 `dev`。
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
