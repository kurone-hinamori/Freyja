import type { ComponentType } from "react";
import type { EngineKind, ModelProfile, Settings } from "../../types";
import { AnimaLab } from "./AnimaLab";
import { K2Lab } from "./K2Lab";
import { MossLab } from "./MossLab";
import { SdxlLab } from "./SdxlLab";

// モデルの専用ページ。種類ごとに1つ作って LABS に足す。

export interface LabProps {
  settings: Settings;
  profile: ModelProfile;
  onOpenSettings: () => void;
}

export const LABS: Partial<Record<EngineKind, { page: ComponentType<LabProps>; features: string }>> = {
  moss: { page: MossLab, features: "プロンプトエンハンサー・レイアウト(BBOX)・画像編集" },
  anima: { page: AnimaLab, features: "Turbo LoRA(2.9B)・画家タグの比較" },
  anima38: { page: AnimaLab, features: "画家タグの比較" },
  anima_delta: { page: AnimaLab, features: "画家タグの比較" },
  k2_anilume: { page: K2Lab, features: "公式のエンハンサー・参照画像" },
  krea2_turbo: { page: K2Lab, features: "公式のエンハンサー・参照画像" },
  checkpoint: { page: SdxlLab, features: "高解像度の仕上げ・絵師とキャラクターのタグ・品質タグの比較" },
};

export const hasLab = (p: ModelProfile) => !!LABS[p.engine];
