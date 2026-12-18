/** ComfyUI の API 形式のワークフロー */
export type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
export type Link = [string, number];
