import type { ComponentType } from "react";
import type { EngineKind, ModelProfile, Settings } from "../../types";
import { AnimaLab } from "./AnimaLab";
import { MossLab } from "./MossLab";

// モデルの専用ページ。種類ごとに1つ作って LABS に足す。

export interface LabProps {
  settings: Settings;
  profile: ModelProfile;
  onOpenSettings: () => void;
}

export const LABS: Partial<Record<EngineKind, { page: ComponentType<LabProps>; features: string }>> = {
  moss: { page: MossLab, features: "プロンプトエンハンサー・レイアウト(BBOX)・画像編集" },
  anima: { page: AnimaLab, features: "Turbo LoRA・画家タグの比較" },
};

export const hasLab = (p: ModelProfile) => !!LABS[p.engine];
