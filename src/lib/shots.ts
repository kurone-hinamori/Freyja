import type { Run, RunResult, Shot } from "../types";

// 比較で、1つのモデルが続けて描いた画像(shots)の扱い。
// 1枚目の時間にはモデルの読み込みが入るため、速さは2枚目以降の平均で比べる。

/** 結果の画像。1枚ずつしか作らなかった前の版の履歴は、1枚として扱う */
export function shotsOf(run: Pick<Run, "seed">, r: RunResult): Shot[] {
  if (r.shots) return r.shots;
  return r.image ? [{ seed: run.seed, image: r.image, seconds: r.seconds }] : [];
}

/** 1つのモデルで作る枚数 */
export const countOf = (run: Pick<Run, "count">) => Math.max(1, run.count ?? 1);

/** 比較の画像のファイル名(読み込むため) */
export const imagesOf = (run: Run): string[] => run.results.flatMap((r) => shotsOf(run, r).flatMap((s) => (s.image ? [s.image] : [])));

export interface Timing {
  /** 1枚目(モデルの読み込みを含む) */
  first?: number;
  /** 2枚目以降の平均 */
  rest?: number;
  /** 平均に使った枚数 */
  restCount: number;
}

export function timingOf(shots: Shot[]): Timing {
  const rest = shots.slice(1).flatMap((s) => (s.seconds === undefined ? [] : [s.seconds]));
  return { first: shots[0]?.seconds, rest: rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : undefined, restCount: rest.length };
}

/** 秒の表示(前の版の履歴は整数、いまは小数1桁) */
export const secondsText = (v: number) => `${Number.isInteger(v) ? v : v.toFixed(1)}秒`;
