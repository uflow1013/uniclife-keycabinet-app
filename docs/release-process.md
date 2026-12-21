# 版本更新与发布流程

本文把日常改代码、合并、发布三件事串成一条线，覆盖后端、iOS、Android 三条发布链路。各环节的细节与原始规则见：

- 分支与 CI 规则：[ci-cd-review-bot.md](ci-cd-review-bot.md)
- 后端部署、环境变量、Render：[deployment/README.md](deployment/README.md)
- 下载页、固定二维码、Android 安装包、OTA：[download-qr/README.md](download-qr/README.md)
- App Store 素材：[app-store/README.md](app-store/README.md)

## 一、先判断：这次改动要发什么

| 改动内容 | 后端 | OTA 热更新 | 新原生安装包（iOS / Android） |
| --- | --- | --- | --- |
| 只改后端接口、数据库 | 需要 | 不需要 | 不需要 |
| 只改前端 JS、页面、文案、样式、图片资源 | 不需要 | 需要 | 不需要 |
| 改了原生部分：权限、原生模块、`app.json` 插件、包名、图标、启动图、升级 Expo SDK | 视情况 | 不能代替 | 需要，并提升版本号 |
| 前后端接口一起改 | 需要，且先发 | 需要或需要新包 | 视前端改动而定 |

判断原生改动的简单办法：如果改动需要重新执行 `expo prebuild` 或新增了带原生代码的依赖，就必须发新安装包。

## 用户入口：固定二维码与下载页

给用户的入口只有一个二维码，它指向 GitHub Pages 下载页 `https://uflow1013.github.io/uniclife-keycabinet-app/`。页面会识别手机系统：iPhone 按钮直接打开 App Store 产品页，Android 用户进入说明页后下载 APK。只要下载页地址不变，更新应用版本无需重印二维码。

下载页源码在本仓库 `site/`，**和其他代码走同样的 `dev → main` PR 流程**，合并到 `main` 后由 `.github/workflows/pages.yml` 自动发布（只发布 `site/` 生成的页面）。要改说明文字或链接，编辑 `site/generate_download.py` 顶部的常量和文案即可。

**iOS 固定下载链接：** `site/generate_download.py` 的 `APP_STORE_URL` 已配置为 `https://apps.apple.com/app/id6809292074`，中英文首页的 iPhone 按钮直接打开该链接。链接不写国家或版本号，同一应用后续更新无需改链接。各地区能否下载由 App Store Connect 的销售范围和上架状态决定，详见 [download-qr/README.md](download-qr/README.md)。

## 二、从改代码到合入 main（所有改动共用）

仓库规则：`dev`、`main` 禁止直接推送，所有改动必须经 GitHub Pull Request 且 `CI / check` 通过。

```text
本地改代码 → 本地检查 → push 实现分支 → PR 到 dev → CI 通过 → 合并 dev
   → PR dev 到 main → CI 通过 → 合并 main → Render 自动部署后端 → 按需发布移动端
```

1. 从最新的 `dev` 创建分支，名称用 `feat/*`、`fix/*`，或者继续使用 `ltdev`：

   ```bash
   git fetch origin
   git checkout -b feat/xxx origin/dev
   ```

2. 本地开发，改动涉及接口字段时，先更新 `shared/` 契约和 `docs/api`，再改前后端（见 AGENTS.md 的契约规则）。

3. 推送前在仓库根目录运行与 CI 完全一致的检查：

   ```bash
   pnpm --filter @uniclife/shared build
   node --test scripts/check-ota.test.mjs
   pnpm check
   ```

   它依次执行 lint、类型检查、测试。前端改动还应在 `frontend/` 里执行 `npx expo-doctor`，原生改动需要在真机上验证。

4. 提交并推送实现分支：

   ```bash
   git add <具体文件>
   git commit -m "feat: 简述改动"
   git push origin feat/xxx
   ```

5. 在 GitHub 创建 PR：`feat/xxx → dev`。看 **Actions / Checks** 里 `CI / check` 变绿后合并。CI 红了先本地复现再修，不要绕过。

6. 需要上线时，创建第二个 PR：`dev → main`，CI 通过后合并。**合并到 `main` 是后端的生产发布动作，也是移动端发布的前置条件。**

7. 紧急修复：从 `main` 拉 `fix/*`，PR 合入 `main`，然后必须再通过 PR 把它同步回 `dev`，避免两个分支分叉。

8. 可选的 GitLab 备份：

   ```bash
   git fetch origin --prune
   git push gitlab origin/main:refs/heads/backup/github-main origin/dev:refs/heads/backup/github-dev
   ```

## 三、后端发布流程（Render）

触发方式：代码合并到 GitHub `main`，Render 在 GitHub 检查全部通过后自动部署（`autoDeployTrigger: checksPass`）。你不需要手动执行任何命令。

Render 的构建命令会依次执行：安装依赖、构建后端、**执行数据库迁移**。迁移失败则整个部署失败，旧版本继续运行。

### 1. 没有数据库变更的发布

1. 按第二节合并到 `main`。
2. 打开 Render Dashboard 观察部署日志，等待状态变为 Live。
3. 验证健康检查返回 `code: "OK"`：

   ```bash
   curl https://<你的服务域名>/api/v1/health
   ```

4. 免费实例闲置会休眠，首次请求可能需要约一分钟冷启动，属于正常现象。

### 2. 有数据库变更的发布

1. 修改 `backend/src/db/schema.ts`。
2. 本地生成迁移文件，并**检查生成的 SQL 是否符合预期**：

   ```bash
   pnpm --filter @uniclife/backend db:generate
   ```

3. 在本地数据库验证迁移：

   ```bash
   pnpm dev:db
   pnpm db:migrate:dev
   ```

4. 把新增的迁移文件、`schema.ts` 一起提交。
5. 在文档中补充：表或字段的用途、索引、约束、回滚策略（AGENTS.md 要求）。
6. 按第二节合并到 `main`，迁移会在 Render 构建时自动运行。
7. **不要在生产库运行 `db:seed:dev`。**

### 3. 后端发布的安全原则

- **先发后端，再发前端。** 新接口先上线，新版 App 才能安全调用。
- **后端必须兼容旧版 App。** 用户不会同时升级：Android 通过 OTA 更新有延迟，iOS 要经过审核，老版本会长期存在。不要直接删除或重命名接口字段，改用「先新增、等老版本基本消失后再删除」的两步走。
- 数据库迁移同理：先新增列或表，不要在同一次发布里删除仍被旧代码使用的列。
- Render 可以在 Dashboard 回滚到上一次部署，但**回滚不会撤销已经执行的数据库迁移**，所以迁移必须向后兼容。
- 新增环境变量时，先在 Render 配置好值，再合并代码；同时更新 `.env.example` 和部署文档。

## 四、Android 发布流程

Android 有两种发布方式，按第一节的表格选择。

### A. 前端只改 JS 或资源：OTA 热更新（用户不用重新安装）

Android 和 iOS 使用同一套 OTA 流程。首次发版前完成 [GitHub 环境、EAS 变量和通道配置](ci-cd-review-bot.md#ota-发布检查)。工作流默认勾选 `verify_only`，只预检不发布。确认要向对应设备发送补丁时取消勾选，发布前仍会重做预检。安装包必须已启用 Expo Updates。Expo Go、Web 和无通道的本地开发包无法接收本流程的更新。

1. 通过 PR 合入 `dev`，确认该提交的 push CI 通过。在 GitHub Actions 手动运行 **Publish EAS Update**，分支选择 `dev`，通道选 `preview`。指定平台、目标安装包版本（如 `1.1.2`）和更新说明。内测通道覆盖全部匹配设备。
2. 用同一原生版本的 preview 包验证。先在旧版离线新增钥匙、借出、归还，再安装补丁并恢复网络。确认队列按顺序同步且每个请求只处理一次。验证下载中断、手动重试、强制关闭后离线启动、退回旧代码再同步。不能安全回退的改动先解决兼容问题。
3. 将验证过的代码通过 `dev → main` PR 发布，确认 CI 通过和后端就绪。工作流分支选 `main`，通道选 `production`，核对 `platform`（`all`、`android`、`ios`）、`runtime`、`message` 和 `rollout`。默认首批 5%，仅单端改动时选对应平台。通过 GitHub 环境审批后，保留 Actions 摘要中的提交、更新组 ID 和各端更新 ID。
4. 在 EAS 控制台检查启动失败率、回退与覆盖情况，同时验证登录、扫码、借还、离线同步。未确认稳定前不扩大比例。只在批准的发布窗口从 `frontend/` 执行下方对应操作，每次核对更新组、平台和 runtime。

| 操作 | 命令 |
| --- | --- |
| 查看目标更新组 | `pnpm dlx eas-cli@28.3.1 update:view <GROUP_ID>` |
| 扩量到 20%，核验后可改为 50 或 100 | `pnpm dlx eas-cli@28.3.1 update:edit <GROUP_ID> --rollout-percentage 20` |
| 撤销进行中的灰度 | `pnpm dlx eas-cli@28.3.1 update:revert-update-rollout --group <GROUP_ID>` |
| 完成全量后撤回最新问题更新 | `pnpm dlx eas-cli@28.3.1 update:rollback <BAD_GROUP_ID> --platform <android或ios或all>` |

回滚会重新发布上一批代码，若没有上一批则退回安装包内置代码。回滚同样需要联网下载和重新启动。回滚不会恢复本地数据。必须确认目标代码能读取已写入的队列和缓存，尤其是早于离线队列保护的内置版本。不兼容时发布向前修复，勿清空用户数据。详见 [Expo 灰度](https://docs.expo.dev/eas-update/rollouts/) 和 [错误恢复](https://docs.expo.dev/eas-update/error-recovery/)。

#### 用户如何获取与核对更新

- 冷启动由原生 `ON_LOAD` 检查，等待时间为 0，优先使用本地代码。应用回到前台时，距离上次尝试已满 6 小时会再次检查。上次失败时重试间隔缩短到 5 分钟。恢复网络后补查，连续断连时 5 分钟内最多触发一次。用户主动离线时暂停应用内检查，原生冷启动检查独立执行。
- 登录后打开「我的 → 应用设置 → 应用更新」。可以手动检查，看当前安装版本、可用的构建号、完整更新 ID、最近一次检查时间，以及本机从启用本功能后实际运行过的最近 5 个版本。更新 ID 按平台区分，和 Actions 摘要中的更新组 ID 不同。
- 补丁自动下载，默认下次冷启动生效。只有用户点击「重启应用并更新」才会主动重载。请求未结束、工作区刷新、存在待同步或冲突记录时，先处理再手动重启。遇到无法读取的旧队列时，保留数据并允许应用修复补丁，详见 [离线保护](offline-sync.md#升级和回退时保护待同步数据)。

项目的 `appVersion` 策略要求安装包版本、目标平台和更新通道匹配。修复现有版本不要提高 `expo.version`。原生依赖、权限或构建配置变化须评估并发布新包，随后在同一 PR 流程中登记对应平台的原生指纹。不能只改版本号让不兼容代码通过检查。

### B. 改了原生部分：发新的 APK

1. 在一个 PR 里把 `frontend/app.json` 的 `expo.version` 提升（例如 `1.0.0 → 1.1.0`），按第二节合并到 `main`。Android 的 `versionCode` 由 EAS 远端自动递增，不需要手动改。
2. 在最新的 `main` 上打标签并推送，**标签必须与 `app.json` 的版本严格对应**：

   ```bash
   git checkout main && git pull origin main
   git tag android-v1.1.0
   git push origin android-v1.1.0
   ```

3. GitHub Actions 的 `Android release` 自动运行：校验标签与版本号、校验提交已在 `main`、调用 EAS 构建 `apk` profile、上传 `uniclife-android.apk` 到 GitHub Release。
4. 构建大约 10 到 30 分钟。完成后在 **Releases** 页面能看到新版本。
5. **二维码和下载页都不用改**：二维码只指向下载页，下载页的 Android 按钮指向 `releases/latest/download/uniclife-android.apk`，总是下载最新 Release。
6. 在一台手机上扫码，从下载页进入 Android 页面安装验证，确认能**覆盖安装**旧版本（签名和包名保持不变）。

注意：

- keystore 由 EAS 保存，**千万不要丢失或重新生成**，否则老用户无法覆盖安装。
- 工作流失败时，可以在 **Actions → Android release → Run workflow** 输入已有标签重新运行，同名标签会覆盖 APK。
- 打错标签需要删除时：

  ```bash
  git push origin :refs/tags/android-v1.1.0
  git tag -d android-v1.1.0
  ```

### C. App 内 APK 更新提示

带更新提示的 Android 生产版在启动时查询 GitHub 的最新正式 Release。只有 `android-vX.Y.Z` 比当前安装版本更高，且 `uniclife-android.apk` 已上传时，才会显示「发现新版本」。点击「打开下载页」会用浏览器打开官方安装指南，用户下载后通过 Android 安装器覆盖安装。

查询成功且没有新版时，最早在 6 小时后的启动再次检查。选择「稍后」或打开下载页后，最早在 24 小时后的启动再次检查。断网或 GitHub 请求失败时，App 继续正常启动。

旧版安装包只能收到兼容该版本的 OTA，不能直接向它推送当前版本的代码。APK 提醒和应用内补丁检查彼此独立。

## 五、iOS 发布流程（TestFlight 与 App Store）

iOS 没有 GitHub Actions 工作流，目前由本地命令触发 EAS 构建。iOS 同样可以使用 OTA。

### A. 前端只改 JS 或资源：OTA

按第四节 A 发布。只修复 iOS 时选择 `ios`，两端均适用时才选择 `all`。

评估 [App Store 审核指南 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements)。新增或改变功能的代码需走商店审核。

### B. 改了原生部分，或者要正式上新版本：构建并提交

1. 按第二节把改动合并到 `main`，需要时提升 `frontend/app.json` 的 `expo.version`。iOS 的 `buildNumber` 由 EAS 远端自动递增。
2. 在 `main` 最新代码上，进入 `frontend/` 完成检查：

   ```bash
   cd frontend
   pnpm lint && pnpm typecheck && pnpm test
   npx expo-doctor
   ```

3. 构建并自动提交到 App Store Connect：

   ```bash
   pnpm dlx eas-cli@latest build --platform ios --profile production --auto-submit
   ```

4. 如果构建成功但提交失败（比如配置有误），修好配置后复用同一个构建，不用重新构建：

   ```bash
   pnpm dlx eas-cli@latest submit --platform ios --profile production --id <build-id>
   ```

5. 进入 **App Store Connect → UnicLife → TestFlight**，等待 Apple 处理构建（通常几分钟到几十分钟）。
6. 先用**内部测试**真机验证：扫码、相机权限、联网、断网重连、推送通知。
7. 要对外正式发布时，在 App Store Connect 的 App Store 标签页里选择这个构建，填写版本说明，**点击「提交审核」**。审核结果由 Apple 决定，通常需要一到数天。
8. 通过审核后，选择手动发布或自动发布。

商店文案、截图在 [app-store/](app-store/README.md) 中维护，上传前需要对照最终功能再核对一遍。

## 六、三条链路总览

| | 后端 | Android | iOS |
| --- | --- | --- | --- |
| 触发 | 合并到 `main` | 推送 `android-vX.Y.Z` 标签 | 本地运行 EAS 命令 |
| 自动化程度 | 全自动（Render） | 全自动（GitHub Actions + EAS） | 半自动（命令行触发） |
| 产物 | 线上 API | `uniclife-android.apk`（经下载页分发） | TestFlight / App Store 构建（经下载页跳转 App Store） |
| 是否需要审核 | 否 | 否（直接分发） | 是（Apple 审核） |
| 热更新 | 不适用 | EAS Update 到 `production` | EAS Update 到 `production` |
| 前置条件 | CI 通过 | 提交已在 `main`、版本号与标签一致、`EXPO_TOKEN` | EAS 凭据、App Store Connect 权限 |

## 七、一次完整版本发布的推荐顺序

1. 确认后端兼容旧版 App，需要的迁移已写好并本地验证。
2. 开发完成，本地 `pnpm check` 通过。
3. 推送实现分支，PR 到 `dev`，CI 通过后合并。
4. PR `dev → main`，CI 通过后合并，**后端自动发布**。
5. 在 Render 确认部署成功，访问 `/api/v1/health` 返回 `OK`。
6. 如果有原生改动：提升 `app.json` 版本号（走 PR 合入 `main`），然后：
   - 推送 `android-vX.Y.Z` 标签发布 Android。
   - 运行 iOS 的 EAS 构建并提交 TestFlight。
7. 兼容的 JS 修复按第四节 A 完成内测，再从 `main` 灰度发布。
8. 真机验证后，iOS 在 App Store Connect 提交审核。
9. iOS 通过审核并上架后，验证下载页的 iPhone 按钮能打开 `https://apps.apple.com/app/id6809292074`，并核对目标国家/地区可下载。该链接已固定配置，后续版本无需重复修改；网页改动仍走 PR 合并到 `main` 后发布。

## 八、发布前检查清单

- [ ] `pnpm check` 本地通过，GitHub 上 `CI / check` 为绿色
- [ ] 没有提交 `.env`、密钥、Token、证书
- [ ] 接口字段变更已同步 `shared/` 和接口文档
- [ ] 数据库迁移向后兼容，已写回滚说明
- [ ] 新增环境变量已配置到 Render 或 EAS，并更新了 `.env.example`
- [ ] 版本号：原生发布时 `app.json` 的 `expo.version` 已提升
- [ ] Android 标签格式为 `android-v` + 版本号，且与 `app.json` 一致
- [ ] GitHub Secret `EXPO_TOKEN` 有效
- [ ] 真机验证过登录、扫码、领取、归还和离线重连
- [ ] 钥匙领取、归还、授权等关键动作的确认与失败提示正常

## 九、常见问题

**推送了标签但 Actions 没有出现 Android release？**
标签指向的提交里必须已经包含 `.github/workflows/android-release.yml`，并且该提交要已合并到 `main`。

**Android release 报「标签与版本不一致」？**
标签 `android-vX.Y.Z` 必须等于 `frontend/app.json` 的 `expo.version`。

**OTA 发布了但用户没收到？**
核对用户的安装包版本、平台、通道、灰度覆盖范围和更新 ID。打开应用更新页手动检查。已下载时可在安全状态下重启，或等下次冷启动。

**后端部署失败？**
先看 Render 日志，多数是迁移 SQL 报错或缺少环境变量；失败时旧版本仍在运行，修好后重新合并即可。

**想回退？**

1.1.0 客户端分发后，后端回滚目标必须保留两条离线回执接口和按 `loanId` 绑定归还的语义。优先前向修复。

后端在 Render 回滚上一个部署（数据库迁移不会回退）；OTA 重新发布上一个版本的更新；原生包需要重新发新版本。
