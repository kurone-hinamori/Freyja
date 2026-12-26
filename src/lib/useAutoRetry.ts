import { useEffect, useRef } from "react";
import { ComfyMaintenance } from "./comfy";

/** ComfyUI がメンテナンス中だったとき、知らせてきた時間が過ぎたら一度だけやり直す(画面を閉じたら取りやめる) */
export function useAutoRetry() {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);
  return {
    cancel,
    after: (e: unknown, again: () => void) => {
      cancel();
      if (e instanceof ComfyMaintenance) timer.current = setTimeout(again, e.retryAfter * 1000);
    },
  };
}
