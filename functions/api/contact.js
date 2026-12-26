// Cloudflare Pages の入口。中身は Vercel と共通の api/contact.mjs。
import { handleContact } from "../../api/contact.mjs";

export const onRequestPost = ({ request, env }) => {
  // 迷惑送信よけの鍵が無いまま公開されたときに、確認なしで送れてしまわないように断る
  if (!env.TURNSTILE_SECRET_KEY?.trim()) {
    console.error("TURNSTILE_SECRET_KEY が未設定です。Cloudflare Pages の「変数とシークレット」に登録して、デプロイし直してください");
    return Response.json({ error: "送信の確認が設定されていません" }, { status: 503 });
  }
  // 差出人は会社の住所（forest-kk.co.jp は Resend で確認済み。共用の住所だと迷惑メールに入りやすい）
  return handleContact(request, { CONTACT_FROM: "株式会社フォレスト ホームページ <noreply@forest-kk.co.jp>", ...env });
};
