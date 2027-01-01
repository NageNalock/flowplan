export type PrivateCapabilityId = "resume" | "studio";

export interface PrivateCapabilityDef {
  id: PrivateCapabilityId;
  label: string;
  description: string;
  keywords: string;
  icon: "resume" | "studio";
}

/**
 * Registry of owner-only private capabilities.
 * Invisible until the owner toggles on "隐私能力" and passes password verification.
 * Add new private tools here and mount them in PrivateCapabilityHost.
 */
export const PRIVATE_CAPABILITIES: readonly PrivateCapabilityDef[] = [
  {
    id: "resume",
    label: "简历排版",
    description: "结构化填槽自动排版，支持智能一页与矢量 PDF 导出",
    keywords: "resume cv 简历 排版 隐私",
    icon: "resume",
  },
  {
    id: "studio",
    label: "灵感画室",
    description: "零客户端落盘的私有云端生图工作台，支持批量队列与模型管理",
    keywords: "studio image 灵感 画室 生图 隐私",
    icon: "studio",
  },
];
