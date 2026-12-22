# App Store 上架素材

本目录保存 App Store Connect 使用的截图与文案草稿：

- `screenshots/`：符合 iPhone 截图尺寸要求的 PNG 文件。
- `google-play/`：512 × 512 应用图标和 1024 × 500 置顶大图，以及导出与使用说明。
- `concepts/blue-launch-v1/`：基于现有英文截图制作的品牌蓝上架宣传概念图、生成提示词与使用说明；用于视觉评审，正式上传前需适配目标截图尺寸并复核界面细节。
- `concepts/editorial-collage-v2/`：弱化设备外观的三连屏拼接概念图，以界面裁片、错位排版和跨画面元素展示功能。
- `metadata/zh-Hans.txt`：简体中文推广文本、描述和关键词。
- `metadata/en-US.txt`：英文推广文本、描述和关键词。
- `metadata/routing-app-coverage-not-required.txt`：路由 App 覆盖地区字段说明。

文案应在上传前结合最终功能再次核对。钥匙柜应用不提供点到点导航，也未声明
`MKDirectionsApplicationSupportedModes`，因此不应上传 Routing App Coverage GeoJSON 文件。

