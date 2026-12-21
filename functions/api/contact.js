// Cloudflare Pages の入口。中身は Vercel と共通の api/contact.mjs。
import { handleContact } from "../../api/contact.mjs";

export const onRequestPost = ({ request, env }) => {
  // 迷惑送信よけの鍵が無いまま公開されたときに、確認なしで送れてしまわないように断る
  if (!env.TURNSTILE_SECRET_KEY?.trim()) {
    console.error("TURNSTILE_SECRET_KEY が未設定です。Cloudflare Pages の「変数とシークレット」に登録して、デプロイし直してください");
    return Response.json({ error: "送信の確認が設定されていません" }, { status: 503 });
  }
  return handleContact(request, env);
};
