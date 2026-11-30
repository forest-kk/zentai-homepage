// お問い合わせフォームの送信先（Vercel Functions）。
// トップページ（日本語・英語）のフォームから届いた内容を、Resend でメールにして送る。
// Hassoo のホームページ（hassoo-site/app/api/contact/route.ts）と同じ作り。
//
// 必要な環境変数（Vercel の Settings → Environment Variables）
//   RESEND_API_KEY  Resend の API キー
//   CONTACT_TO      届け先のメールアドレス（省略時は info@forest-kk.co.jp）
//
// 公開先を Cloudflare に移すときは、handleContact をそのまま Pages Functions から呼べばよい。

import { createHash } from "node:crypto";

const DEFAULT_TO = "info@forest-kk.co.jp";

// 項目と、メールに書く見出し（この順で本文に並ぶ）
const FIELD_LABELS = {
  name: "お名前",
  company: "会社名・団体名",
  email: "メールアドレス",
  tel: "電話番号",
  message: "お問い合わせ内容",
  privacyConsent: "個人情報の取り扱いへの同意",
  lang: "送信元のページ",
};
const REQUIRED = ["name", "email", "message", "privacyConsent"];

// 入力サイズの上限（フォーム以外から大量・巨大なデータを送られて、メール送信枠や受信箱を使い切られないようにする）
const MAX_BODY_BYTES = 64_000;
const MAX_BODY_CHARS = 20_000;
const MAX_LENGTH = { name: 100, company: 200, email: 254, tel: 50, message: 5000, privacyConsent: 100, lang: 10 };

// メールアドレスの形式（空白・制御文字・複数の@・引用符などを含まず、ドメインに「.」を含む）
const EMAIL_PATTERN = /^[^\s\x00-\x1f\x7f@<>"',;:()\\]+@[^\s\x00-\x1f\x7f@<>"',;:()\\]+\.[^\s\x00-\x1f\x7f@<>"',;:()\\]+$/;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

export async function handleContact(request, env) {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) return json({ error: "送信内容が大きすぎます" }, 413);

  let raw;
  try {
    raw = await request.text();
  } catch {
    return json({ error: "不正なリクエストです" }, 400);
  }
  if (raw.length > MAX_BODY_CHARS) return json({ error: "送信内容が大きすぎます" }, 413);

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "不正なリクエストです" }, 400);
  }
  // null・配列・文字列などは受け付けない
  if (typeof body !== "object" || body === null || Array.isArray(body)) return json({ error: "不正なリクエストです" }, 400);

  // 人には見えない欄（website）に何か入っていたら機械による送信。送ったふりをして何もしない
  if (typeof body.website === "string" && body.website.trim() !== "") return json({ ok: true });

  const missing = REQUIRED.filter((k) => typeof body[k] !== "string" || body[k].trim() === "");
  if (missing.length) return json({ error: "必須項目が不足しています", fields: missing }, 400);

  const tooLong = Object.keys(FIELD_LABELS).filter(
    (k) => typeof body[k] === "string" && body[k].length > (MAX_LENGTH[k] ?? 300));
  if (tooLong.length) return json({ error: "入力が長すぎる項目があります", fields: tooLong }, 400);

  // 返信先（reply_to）にそのまま使うため、形式外・制御文字入りは受け付けない
  const email = body.email.trim();
  if (!EMAIL_PATTERN.test(email)) return json({ error: "メールアドレスの形式が正しくありません", fields: ["email"] }, 400);

  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return json({ error: "メール送信が未設定です" }, 503);
  const to = (env.CONTACT_TO || DEFAULT_TO).trim();

  const isEn = body.lang === "en";
  const lines = Object.keys(FIELD_LABELS)
    .filter((k) => typeof body[k] === "string" && body[k].trim() !== "")
    .map((k) => {
      const v = k === "lang" ? (isEn ? "英語版" : "日本語版") : body[k].trim();
      return `${FIELD_LABELS[k]}: ${v}`;
    });

  // 同じ内容の送信は、24時間以内なら1通だけ届ける（Resend の Idempotency-Key）。
  // 画面のエラーで何度も送り直されたとき、同じお問い合わせが重複して届かないようにする
  const idempotencyKey = `contact-${createHash("sha256").update(JSON.stringify(lines)).digest("hex")}`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: "株式会社フォレスト ホームページ <onboarding@resend.dev>",
        to: [to],
        reply_to: email,
        subject: isEn ? "【ホームページ】お問い合わせ（英語版から）" : "【ホームページ】お問い合わせ",
        text: lines.join("\n"),
      }),
    });
    // 409 は同じ内容の送信がまだ処理中（重複の送り直し）。最初の1通が届くので、送信できたとして扱う
    if (!res.ok && res.status !== 409) {
      console.error(`メール送信に失敗しました (status: ${res.status})`); // 入力内容はログに残さない
      return json({ error: "メール送信に失敗しました" }, 502);
    }
  } catch {
    console.error("メール送信中にエラーが発生しました");
    return json({ error: "メール送信に失敗しました" }, 502);
  }
  return json({ ok: true });
}

// Vercel Functions の入口
export function POST(request) {
  return handleContact(request, process.env);
}
