/**
 * 渲染层门面：清单运行时解析已抽到 shared/feature-manifest.ts，
 * 主进程插件管理器与渲染层注册表共用同一份校验规则；这里保留原导入路径向后兼容。
 */
export {
  parseFeatureManifest,
  parsePluginManifest,
  type FeatureManifest,
  type FeatureManifestKind,
  type FeatureNavManifest,
  type FeaturePanelManifest,
  type FeatureServiceRequirement,
  type FeatureUiManifest,
  type ManifestParseResult,
  type NavSection
} from '../../../shared/feature-manifest'