# 听帧 · Codex 抖音视频 Skill

把抖音分享链接或本地视频发到 Codex，直接问某个时间点发生了什么。听帧会把选定的素材交给当前对话的视频理解工具，结合画面、原声和字幕回答。无需另起服务或配置模型 API 密钥。

> $douyin-video 只看第 15 到 26 秒。声音响起时，画面里的动作已经完成了吗？请标出时间点。

## 安装

可以直接下载 [ZIP 安装包](https://github.com/3413222539-hub/douyin-video-skill/releases/latest/download/tingzhen-codex-skill.zip)，解压后按[使用说明](使用说明.md)操作。使用 Git 时，克隆项目并从仓库根目录安装本地插件。

```sh
git clone https://github.com/3413222539-hub/douyin-video-skill.git
cd douyin-video-skill
codex plugin marketplace add .
codex plugin add tingzhen@tingzhen-local
codex plugin list --marketplace tingzhen-local
```

保留这个目录作为插件源。打开新的 Codex 对话，搜索“听帧”或 `douyin-video`。如果只想安装个人 Skill，可请 Codex 安装 [douyin-video 目录](plugins/tingzhen/skills/douyin-video)，两种方式选一种即可。

## 选择素材

| 输入 | 使用条件 |
| --- | --- |
| MP4 或 WebM 附件 | 当前 Codex 对话能分析视频。可以先用下方样片试运行 |
| 抖音分享文字、短链、带 `modal_id` 的搜索页或作品页 | Node.js 20+。脚本先尝试从公开页面读取指定作品 |
| 需要动态加载的公开播放器 | 另需 Python 3、Playwright 和 Edge、Chrome 或 Chromium。可选装 ffprobe 检查媒体 |
| 账号收到的分享 | 在抖音网页或桌面端自行选片，粘贴公开链接，或在平台允许时保存并附上文件 |

如需浏览器支持，在脚本使用的 Python 环境中运行 `python -m pip install playwright`。缺少可用浏览器时再运行 `python -m playwright install chromium`。在 macOS 或 Linux 上将命令中的 `python` 换成 `python3`。

## 用合成样片试一次

把 [A.mp4](示例/A.mp4) 和 [B.mp4](示例/B.mp4) 一起附到对话，输入下面这句话。

> $douyin-video 比较两个视频，分别标出响声和滑块停止的时间。哪个先响后停，哪个先停后响？

两段滑块都在约 2.8 秒停下。A 在约 2.4 秒响，B 在约 3.1 秒响。可以用这个例子检查视频工具是否同时读到了画面和声音。

## 数据与限制

- 只处理用户指定、有权使用的素材。不会登录账号、读取浏览器登录信息或自动收取私信。遇到验证、登录要求或下载限制时停止。
- 浏览器按正常速度播放，单次最多读取 600 秒。播放副本的清晰度、音轨和时间精度受播放条件影响。仅取得标题时无法判断视频内容。
- 本地媒体可能提交给当前 Codex 服务处理。链接产生的临时文件位于运行目录的 `work/douyin-video/`，追问结束后可自行清理。该目录已加入 Git 忽略规则。

更多用法见[使用说明](使用说明.md)和 [SKILL.md](plugins/tingzhen/skills/douyin-video/SKILL.md)。

## 运行离线测试

使用 Node.js 20+，在仓库根目录运行以下命令。测试使用模拟页面、模拟播放器和合成样片，无需登录或访问抖音。

```sh
node --test tests/douyin.test.mjs
```

## 许可证

项目采用 [MIT 许可证](LICENSE)。该许可覆盖本项目随附的代码、文档与合成样片。第三方平台上的视频归各自权利人所有。
