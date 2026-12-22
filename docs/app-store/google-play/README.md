# 商店应用图标与置顶大图

根据用户提供的商店表单截图准备，文案沿用前两版的英文方向。

| 上传栏位 | 文件 | 规格 |
| --- | --- | --- |
| 应用图标 | `app-icon-512.png` | 512 × 512，PNG，小于 1 MB |
| 置顶大图 | `feature-graphic-1024x500.png` | 1024 × 500，PNG，小于 15 MB |
| 手机屏幕截图 | `phone-screenshots/01-*.png` 至 `04-*.png` | 共 4 张，1080 × 1920（9:16），PNG，每张小于 8 MB |

手机屏幕截图的顺序与说明见 [phone-screenshots/README.md](phone-screenshots/README.md)。独立截图压缩包为 `phone-screenshots-1080x1920.zip`。

图标直接从 `frontend/app.json` 当前使用的 `frontend/src/assets/images/keycabinet_app_logo.png` 缩小导出，保持现有 App 品牌标识一致。

置顶大图使用内置 image_gen，延续 `../concepts/editorial-collage-v2/` 的奶油白、浅蓝、品牌蓝与界面裁片风格，不展示手机硬件。提示词见 [feature-graphic-prompt.md](feature-graphic-prompt.md)。原始生成图为 `feature-graphic-source.png`，上传请选择上述指定尺寸的文件。

文件已核对像素、格式、大小与无透明通道；大图中的功能卡片是基于现有界面的宣传重组，正式上传前可结合最终产品版本复核文案。
