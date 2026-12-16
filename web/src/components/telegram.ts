import { api } from "../api.ts";
import { errorText, toast } from "./ui.tsx";

export const TELEGRAM_BOT = (import.meta.env.VITE_TELEGRAM_BOT as string | undefined)?.replace(/^@/, "") || undefined;

/**
 * Make a one-time link code and open Telegram with it, so the owner only taps Start.
 * The tab is opened before the request so a pop-up blocker allows it; with no bot configured,
 * the code is shown instead so it can be sent by hand.
 */
export function startTelegramLink(companyId: string, show: (l: { code: string; instructions: string }) => void) {
  const tab = TELEGRAM_BOT ? window.open("", "_blank") : null;
  api.telegramLink(companyId).then(
    (l) => {
      if (tab && TELEGRAM_BOT) {
        tab.location.href = `https://t.me/${TELEGRAM_BOT}?start=${l.code}`;
        toast("Opening Telegram. Tap Start to link.");
      }
      show(l);
    },
    (e) => {
      tab?.close();
      toast(errorText(e));
    },
  );
}
