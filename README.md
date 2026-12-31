# AI 公司（AI Company Space）

一个运行在 Muse 中的「AI 公司」空间：负责人一句话下发任务，调度员把任务拆解并分派给调研、写作、开发、运营、质检五个工种执行，进度、受阻、交付与验收都在一间可交互的 3D 办公室里实时呈现。

## 功能

- **3D 办公室主界面**：调度、调研、写作、开发、运营、质检六位员工在办公室里走动、开会、到调度台听令；会议室、茶水间、休闲角等场景齐全，夜晚室内灯火通明。点任意员工，他会走到调度台听令并打开预选该工种的派单面板。
- **任务下发与拆解**：一句话下发任务，调度员自动拆解为工种子任务并启动执行；也可点名某个工种优先接单。
- **任务看板**：按工种筛选、按流程分组折叠，查看每个工种自己的工作、进度与产出。
- **受阻不静默**：子任务受阻、长时间无进展或待验收超时会被显眼上报，并给出批准继续 / 重新调度 / 退回重做 / 取消的一键解阻；可重试的临时失败自动退避重试。
- **交付与验收**：交付摘要、交付物清单、复盘沉淀回写看板，负责人验收通过或退回重做；交付记录完整归档。
- **自动化模板**：内置晨间简报、每日巡检、优惠雷达、免费入库、支付风险监控等派单模板，点选填入下发框、补好细节即可启用。

员工只按工种称呼：调度、调研、写作、开发、运营、质检。

## 环境要求

- 一个可用的 [Muse](https://muse.ai) 账号与空间（Space）运行环境。本项目是 Muse TypeScript 空间，依赖运行时提供的 `@hatch/space-sdk`（该 SDK 由 Muse 空间构建环境提供，不在公开 npm registry 上，不要从不明来源下载同名包）。
- 如需在本地阅读或修改源码：[Bun](https://bun.sh) 1.3+ 与 TypeScript 5.6+。注意本地 `bun install` 无法解析 `@hatch/space-sdk`，类型检查与构建在 Muse 空间环境中完成。

## 安装与启动

### 方式一：安装为 Muse 空间（推荐）

1. 克隆本仓库：

   ```bash
   git clone https://github.com/zhaozeminA/ai-company-space.git
   cd ai-company-space
   ```

2. 在 Muse 中把本仓库安装为一个 TypeScript 空间（把仓库地址发给你的 Muse，请它按 TypeScript 空间部署）。运行时会提供 `@hatch/space-sdk`、应用 `drizzle/` 下的数据库迁移并构建客户端。
3. 打开空间即可使用：点「下发任务」或任意员工下发第一件任务，看板从空开始，所有计数都来自真实任务记录。

### 方式二：本地查看源码

```bash
git clone https://github.com/zhaozeminA/ai-company-space.git
cd ai-company-space
bun install   # 公开依赖；@hatch/space-sdk 由 Muse 运行时提供，本地无法安装
```

本地只能阅读与编辑源码；完整构建与运行请走方式一。

## 配置

本项目不需要任何环境变量、API 密钥或第三方账号即可运行。`.env.example` 仅作占位说明，不要在其中写入真实密钥。空间名称、slug 与入口在 `space.json` 中声明，可按你的部署改名：

```json
{
  "name": "AI 公司",
  "slug": "ai-company",
  "runtime": "typescript",
  "entry": "client/dist/index.html"
}
```

## 目录说明

```text
client/
  index.html          入口页面
  build.mjs           客户端构建（由 SDK 统一配置）
  src/
    App.tsx           主界面：派单、看板、交付记录、自动化模板
    Studio3D.tsx      3D 办公室场景与员工行为
    api.ts            类型化动作客户端
    main.tsx          客户端入口
    theme.css         主题样式
server/
  src/
    actions.ts        服务端动作：下发、拆解、回写、解阻、巡检
    schema.ts         数据模型（任务 / 子任务 / 活动记录）
drizzle/              数据库迁移（空库建表，不含任何数据）
space.json            空间声明
package.json          依赖与脚本
```

## 灵感来源

- 本空间的视觉与功能结构曾参考一篇公开分享的自动化空间作品，仅借鉴布局、配色与功能结构，未使用其作者姓名、文案或数据：https://www.douyin.com/note/7723149621178281657
- 「把 AI 助手组织成一家公司、按工种分派任务」的玩法在 Muse 社区中亦有其他实现，本项目为独立实现。

## 许可证

本项目以 [Apache License 2.0](LICENSE) 开源。你可以自由使用、修改与分发，须保留许可证与版权声明；软件按「现状」提供，不附带任何担保。完整条款见仓库根目录的 `LICENSE` 文件。

第三方依赖（React、three.js、Drizzle ORM 等）保留其各自的许可证。
