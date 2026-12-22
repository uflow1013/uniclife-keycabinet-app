# App Store 上架素材

本目录保存 App Store Connect 使用的截图与文案草稿：

- `screenshots/`：符合 iPhone 截图尺寸要求的 PNG 文件。
- `creative-assets/`：App Store 产品页标题素材。
- `google-play/`：512 × 512 应用图标和 1024 × 500 置顶大图，以及导出与使用说明。
- `concepts/blue-launch-v1/`：基于现有英文截图制作的品牌蓝上架宣传概念图、生成提示词与使用说明；用于视觉评审，正式上传前需适配目标截图尺寸并复核界面细节。
- `concepts/editorial-collage-v2/`：弱化设备外观的三连屏拼接概念图，以界面裁片、错位排版和跨画面元素展示功能。
- `metadata/zh-Hans.txt`：简体中文推广文本、描述和关键词。
- `metadata/en-US.txt`：英文推广文本、描述和关键词。
- `metadata/routing-app-coverage-not-required.txt`：路由 App 覆盖地区字段说明。

## App Store Connect 上传位置

| 栏位 | 文件 | 尺寸 |
| --- | --- | --- |
| App 预览和截屏 → 带灵动岛的 iPhone（中等显示屏） | [钥匙柜概览](screenshots/iphone-6.3-marketing-1206x2622/01-every-key.png)、[借用与归还](screenshots/iphone-6.3-marketing-1206x2622/02-know-who.png)、[活动记录](screenshots/iphone-6.3-marketing-1206x2622/03-clear-record.png)、[功能概览](screenshots/iphone-6.3-marketing-1206x2622/04-at-a-glance.png)，按此顺序上传 | 1206 × 2622 px |
| 标题和搜索结果 → 标题 | [产品页标题图](creative-assets/feature-graphic-3840x1646.png) | 3840 × 1646 px |

四张竖图和标题图采用原有英文宣传原稿，保留文案与界面卡片，通过等比缩放和背景延展适配目标尺寸。两个栏位分别遵循 Apple 的[截屏规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/)和[创意素材规格](https://developer.apple.com/help/app-store-connect/reference/app-information/creative-assets-specifications)。

文案应在上传前结合最终功能再次核对。钥匙柜应用不提供点到点导航，也未声明
`MKDirectionsApplicationSupportedModes`，因此不应上传 Routing App Coverage GeoJSON 文件。

