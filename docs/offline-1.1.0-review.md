# 离线能力与 1.1.0 发布审查

审查日期：2026-12-07。代码基线：`feature/offline`，提交 `3344374`。

结论：已具备离线缓存、单管理员离线写入和联网重放的基础，但存在记录丢失、错误归还和状态恢复缺陷，不建议将当前提交作为正式 1.1.0 发布。

本次只新增审查报告，没有修改业务实现、版本号、分支或标签。原有未提交的商店素材和法律页面保留。

## Git 树与版本

已从 GitHub `origin` 更新远端引用与标签。

```text
e6916a6  origin/dev
  ...   后续集成与功能提交
8550509 android-v1.0.0（现有 Android Release）
3e07244 main / origin/main
3344374 feature/offline / origin/feature/offline / HEAD
```

- `feature/offline` 比 `main` 多 1 个提交，涉及 21 个文件，新增 1,724 行、删除 75 行。
- `main` 比 `origin/dev` 多 24 个提交；本地 `dev` 也没有更新到远端最新位置。后续应以刷新后的远端引用为准，通过 PR 处理集成分支差距。
- 现有标签是 `android-v1.0.0`，GitHub 上有对应的正式 Android Release。
- `frontend/app.json`、`frontend/package.json` 仍是 `1.0.0`。Expo 实际解析的版本也是 `1.0.0`。
- 1.0.0 没有业务工作区缓存及 Outbox；已有断网提示、连接重试和会话缓存，业务借还仍依赖在线 API。

## 已有离线能力及边界

| 能力 | 当前实现 |
| --- | --- |
| 断网查看已有柜体、钥匙和借用 | 缓存最近成功加载的数据，前提是此前已在线登录并同步 |
| 单管理员柜体离线写入 | 支持改名、备注、新增/删除钥匙、借还、清空钥匙及删除柜体 |
| 多管理员柜体 | 界面按只读限制离线操作；缓存成员数量不代表服务器当前成员情况 |
| 联网同步 | 按队列顺序复用现有写 API、requestId 幂等与 expectedVersion |
| 冲突处理 | 有冲突提示、重试及放弃入口，但自动合并范围和状态恢复仍有下述缺陷 |
| 实际硬件开柜 | 未接入真实硬件；离线借还只是软件记录，不代表已完成开柜或传感器确认 |

文档另有矛盾：`docs/offline-sync.md` 同时描述单管理员可离线删除，又笼统写删除必须联网；应按最终产品规则统一。

## 发布前应修复的问题

### 1. P1：旧归还记录可能关闭另一笔新借用

位置：`frontend/src/app-state/provider.tsx:699`、`shared/src/schemas/requests.ts:183`、`backend/src/modules/keys/routes.ts:421`。

归还请求只有 keyId、requestId、时间和版本，没有 loanId。服务端选择钥匙当前的有效借用；客户端遇到版本冲突后会改用服务器最新版本自动重发。

复现场景：设备 A 缓存借用 L1 并离线；同账号的设备 B 在线归还 L1，再借出形成 L2；A 稍后按旧页面归还 L1。同步时版本冲突触发自动重试，服务端可能实际关闭 L2。只要 A 的归还时间晚于 L2 领取时间，日期校验不能阻止。单管理员限制不排除同账号多设备。

建议：归还绑定原借用身份；处理离线借出产生的临时借用 ID；对已完成的同一笔归还返回明确幂等结果。自动重试不能只替换版本号，须先确认对象与借用身份仍匹配。契约变更同步更新共享 schema、后端、接口文档和测试，并兼容旧版 App。

证据：从真实源码抽取队列函数执行，并使用按后端归还逻辑建模的内存 API，观察到 L2 被关闭。尚未运行真实数据库上的该场景。

### 2. P1：上传期间继续离线操作会丢记录

位置：`frontend/src/app-state/provider.tsx:627`、`:666`、`:744`。

入队和同步都是读出整份 Outbox、修改、再整体覆盖，没有共用的串行写入机制。

真实 AppProvider 复现：A 进入队列并开始上传，响应未返回时用户新增离线操作 B，存储里有 `[A,B]`；A 上传完成后，同步程序用之前读出的 `[A]` 删除 A，再保存 `[]`，B 永久丢失，服务器只收到 A。并行入队也能复现两次成功返回、只留下一条。

建议：按账户串行执行所有队列变更；确认成功时只删除最新队列中的对应操作，保留后来新增的操作。覆盖入队、同步、重试、放弃和退出的并发测试。

### 3. P1：一条超长输入会让整批队列被当成空

位置：`frontend/src/app/(details)/cabinets/[cabinetId]/keys/new.tsx:43`、`frontend/src/app-state/provider.tsx:622`、`frontend/src/api/offline-storage.ts:206`。

新增钥匙页面只检查名称非空；离线入队未做共享 schema 校验。保存时直接 JSON 序列化，读取时却校验整个数组，任意一条失败就返回 `[]`。

复现：写入一条合法操作和一条名称为 129 字符的新增钥匙操作，原始存储有 2 条，真实读取函数返回 0 条。下一次保存可能进一步覆盖原始数据。工作区快照也使用整体校验，非法实体可能导致整个快照不能恢复。

建议：入队和乐观更新前完成共享 schema 校验，界面提供对应输入提示；读取失败必须保留原始数据、隔离异常记录并明确提示，不能用空队列表示解析失败。

### 4. P1：会话过期直接清除尚未同步的工作

位置：`frontend/src/app-state/provider.tsx:440`、`:450`、`:603`。

真实 AppProvider 复现：先生成离线操作，再让 session 接口返回 `401 SESSION_EXPIRED`；refresh 会调用 clearAuthentication，直接清理 Outbox 和工作区快照。

长期离线或服务器会话失效后，用户尚未来得及重新登录就失去本地操作。

建议：区分主动退出/删除账户与凭证过期。凭证失效时先停止上传并要求重新认证，隐藏业务数据，同时安全保留待同步工作；同账号重新认证后重新校验权限。相应调整当前“会话失效即清理”的产品与安全文档。

### 5. P1：在线冷启动覆盖仍有待同步操作的本地状态

位置：`frontend/src/app-state/provider.tsx:834`、`:563`、`:598`。

hydrate 成功恢复 session 后直接 loadWorkspace，没有先恢复并重放本地队列。loadWorkspace 用服务器集合替换当前状态，同时覆盖工作区快照。

真实 AppProvider 复现：已缓存改名后的 Local name 及对应 pending 命令；在线重启后展示并持久化 Server name，pending 命令仍存在，hydrate 本身没有上传。之后再次断网会恢复旧状态；离线新增钥匙及借还的本地显示也受同一机制影响。

建议：先恢复本地工作区；服务器基线与本地操作分开存储，展示时叠加尚未确认的操作；成功确认后再移除对应操作，不能直接覆盖待同步工作区。

### 6. P1：离线新增钥匙的后续操作无法同步

位置：`frontend/src/app-state/provider.tsx:159`、`:678`。

离线创建钥匙生成 `local-key-*`。上传创建操作后忽略 API 返回的正式钥匙 ID，后续编辑、借出、归还或删除仍以临时 ID 请求服务端，返回 KEY_NOT_FOUND，并阻塞后续队列。

真实 AppProvider 已复现“离线新增 → 编辑 → 联网”，服务器已成功创建钥匙，后续编辑却仍使用 local-key ID。

建议：持久化临时 ID 与正式 ID 映射，并更新依赖操作及本地引用；保证创建请求已成功但响应丢失、或映射落盘前进程退出时，可以通过 requestId 幂等恢复映射。

### 7. P2：显式离线模式仍会自动上传，提示也被隐藏

位置：`frontend/src/app-state/provider.tsx:764`、`frontend/src/features/app-refresh/network-recovery.tsx:24`、`frontend/src/features/app-refresh/offline-sync-banner.tsx:68`。

setOfflineMode(true) 控制写操作入队，但 performRefresh 不检查 offlineMode，网络恢复回调及 refresh 仍会上传。离线模式下又完全隐藏同步 Banner。

真实 AppProvider 复现：offlineMode 为 true 时刷新会上传并清空 Outbox，页面状态仍标记离线模式。发生冲突时也可能缺少可见的冲突处理入口。

建议：明确“手动离线模式”的产品语义。如切回在线前不上传，应由统一刷新入口和网络恢复监听共同遵守；若允许自动同步，文案和状态展示须准确，冲突入口始终可达。

## 验证与范围

- `RUN_DATABASE_TESTS=false pnpm check`：通过，覆盖仓库现有 lint、类型检查与普通测试；数据库集成测试没有开启。
- `pnpm --dir frontend exec expo config --type public --json`：实际配置版本为 1.0.0，runtimeVersion 策略为 appVersion。
- 真实 AppProvider 的 3 条临时 Jest 测试：确认临时 ID、显式离线模式和在线冷启动三个缺陷。
- 真实 AppProvider 的额外临时 Jest 测试：确认并行入队、上传期间新增操作和会话过期清队列缺陷。
- 真实源码函数的内存复现：确认临时 ID、误归还风险、无效输入使读取队列为空及并行入队缺陷。
- 复现测试的 PASS 表示成功断言当前缺陷，不能解释为功能验收通过。临时测试已从仓库移除。
- 未执行真机飞行模式测试、真实硬件操作、生产业务写入、付费 EAS 构建、标签推送或商店发布。

本机复现材料保存在 `/tmp/uniclife-offline-audit/`，包括 `offline-release-audit.test.tsx`、`runtime-results.md`、`sync-repro.cjs` 和 `sync-repro-output.json`。该目录不是版本化测试，临时文件可能被系统清理。修复 PR 应把对应断言改为正确行为并纳入正式回归测试。

## 1.1.0 标签方案

可以使用 1.1.0 作为离线能力的新小版本，但当前不能直接作为正式发布：

1. 修复上述问题，完成离线连续借还、重启、弱网响应丢失、同步中继续写入、重新认证、冲突放弃和同账号多设备测试，并补正式回归测试。
2. 按 PR 流程处理 dev 与 main 的差距，将实现及版本修改合入 dev。`frontend/app.json` 的 expo.version 和 `frontend/package.json` 统一改为 1.1.0；不需要把后端及共享包的内部版本号一起改成 1.1.0。
3. 经 dev → main PR、GitHub Actions 与审核通过后发布，不直接向 dev/main 推送。
4. 在已经合入 main 且版本确为 1.1.0 的提交上创建 `android-v1.1.0` 标签。现有 `.github/workflows/android-release.yml` 只监听 android-v*，并检查版本一致和 main 提交归属。
5. 推送该标签将触发 EAS APK 构建及 GitHub Release，属于实际发布动作；完成后验收覆盖安装及离线流程。iOS 需要另行构建和走 TestFlight/App Store 流程，Android 标签不负责 iOS 发布。

因为使用 runtimeVersion.policy=appVersion，1.1.0 的 OTA 对应 1.1.0 安装包，现有 1.0.0 安装包不能只靠这个版本的 OTA 升成 1.1.0。Expo 的远端 autoIncrement 管理构建号，不会替代用户可见版本号的修改。

发布流程依据：`AGENTS.md`、`docs/release-process.md`、`.github/workflows/android-release.yml`。版本机制另核对 [Expo App version management](https://docs.expo.dev/build-reference/app-versions/) 和 [Runtime versions and updates](https://docs.expo.dev/eas-update/runtime-versions/)。
