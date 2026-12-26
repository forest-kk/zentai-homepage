// お問い合わせ・採用エントリーのフォームの送信先（Vercel Functions）。
// お問い合わせページ（日本語・英語）と採用ページのフォームから届いた内容を、Resend でメールにして送る。
// Hassoo のホームページ（hassoo-site/app/api/contact/route.ts）と同じ作り。
//
// 必要な環境変数（Vercel の Settings → Environment Variables）
//   RESEND_API_KEY        Resend の API キー
//   CONTACT_TO            届け先のメールアドレス（省略時は info@forest-kk.co.jp）
//   CONTACT_FROM          差出人（省略時は Resend の共用アドレス onboarding@resend.dev。Cloudflare では functions/api/contact.js が会社の住所を入れる）
//   TURNSTILE_SECRET_KEY  Cloudflare Turnstile（迷惑送信対策）の秘密鍵。
//                         入れると、Turnstile の確認を通った送信だけを受け付ける。
//                         先に js/main.js の TURNSTILE_SITEKEY を入れて公開してから設定すること
//                         （逆の順だと、確認欄の無い画面からの送信がすべて断られる）
//
// Cloudflare Pages では functions/api/contact.js が handleContact を呼ぶ（環境変数は Cloudflare 側にも同じ名前で登録する）。

const DEFAULT_TO = "info@forest-kk.co.jp";

// フォームの種類ごとの、項目とメールに書く見出し（この順で本文に並ぶ）・必須項目・件名
const FORMS = {
  contact: {
    labels: {
      name: "お名前",
      company: "会社名・団体名",
      email: "メールアドレス",
      tel: "電話番号",
      message: "お問い合わせ内容",
      privacyConsent: "個人情報の取り扱いへの同意",
      lang: "送信元のページ",
    },
    required: ["name", "email", "message", "privacyConsent"],
    subject: (b) => (b.lang === "en" ? "【ホームページ】お問い合わせ（英語版から）" : "【ホームページ】お問い合わせ"),
  },
  entry: {
    labels: {
      name: "お名前",
      kana: "ふりがな",
      email: "メールアドレス",
      tel: "電話番号",
      workstyle: "希望の働き方",
      division: "興味のある事業部",
      message: "ご質問・自己PRなど",
      privacyConsent: "個人情報の取り扱いへの同意",
    },
    required: ["name", "kana", "email", "tel", "workstyle", "privacyConsent"],
    // 選択肢の項目は、決まった値だけを受け付ける（件名に入るため）
    choices: {
      workstyle: ["正社員", "パート・アルバイト", "インターンシップ", "まだ決めていない・相談したい"],
      division: ["木材", "物流・包装", "運送", "タイヤ販売", "織布", "ホテル", "不動産", "太陽光発電", "特に決めていない"],
    },
    subject: (b) => `【採用サイト】エントリー（${b.workstyle.trim()}）`,
  },
  // ピタフォームのページ（pitaform.html）の技術資料請求・相談
  pitaform: {
    labels: {
      request: "ご相談の内容",
      company: "会社名",
      name: "お名前",
      email: "メールアドレス",
      tel: "電話番号",
      message: "荷物と輸送の条件・ご質問",
      privacyConsent: "個人情報の取り扱いへの同意",
      lang: "送信元のページ",
    },
    required: ["request", "company", "name", "email", "privacyConsent"],
    choices: {
      request: [
        "技術資料がほしい", "試作・試験の相談", "見積もりの相談", "その他の質問",
        // 英語版（en/pitaform.html）の選択肢
        "Request technical documents", "Prototype / test consultation", "Request a quote", "Other question",
      ],
    },
    subject: (b) => `【ホームページ】ピタフォーム（${b.lang === "en" ? "英語版から：" : ""}${b.request.trim()}）`,
  },
};

// 入力サイズの上限（フォーム以外から大量・巨大なデータを送られて、メール送信枠や受信箱を使い切られないようにする）
const MAX_BODY_BYTES = 64_000;
const MAX_BODY_CHARS = 20_000;
const MAX_LENGTH = {
  name: 100, kana: 100, company: 200, email: 254, tel: 50, message: 5000,
  workstyle: 50, division: 50, request: 50, privacyConsent: 100, lang: 10,
};
const MAX_TOKEN_LENGTH = 2048;

// メールアドレスの形式（空白・制御文字・複数の@・引用符などを含まず、ドメインに「.」を含む）
const EMAIL_PATTERN = /^[^\s\x00-\x1f\x7f@<>"',;:()\\]+@[^\s\x00-\x1f\x7f@<>"',;:()\\]+\.[^\s\x00-\x1f\x7f@<>"',;:()\\]+$/;

const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

// Turnstile の確認（人が操作したか）を Cloudflare に問い合わせる。結果は "ok" / "ng"（送る人側の問題）/ "config"（秘密鍵の問題）。
// 落ちたときは理由（Cloudflare の error-codes）をログに残す。入力内容やトークンそのものは残さない
async function verifyTurnstile(token, secret, request) {
  if (typeof token !== "string" || token === "") {
    console.warn("Turnstile: 確認のトークンがありません（確認が終わる前の送信、または画面以外からの送信）");
    return "ng";
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    console.warn("Turnstile: トークンが長すぎます");
    return "ng";
  }
  const params = new URLSearchParams({ secret, response: token });
  const ip = request.headers.get("cf-connecting-ip") || (request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  if (ip) params.set("remoteip", ip);
  try {
    const res = await fetch(TURNSTILE_VERIFY_URL, { method: "POST", body: params });
    // 鍵の間違いなどでは 400 と一緒に理由が返るので、成否にかかわらず中身を読む
    const data = await res.json().catch(() => null);
    if (data?.success === true) return "ok";
    // 例: invalid-input-secret（秘密鍵の間違い）、timeout-or-duplicate（期限切れ・使い回し）、invalid-input-response（偽のトークン）
    const codes = Array.isArray(data?.["error-codes"]) ? data["error-codes"] : [];
    console.warn(`Turnstile: 確認に失敗しました (status: ${res.status}, ${codes.join(",") || "理由不明"})`);
    // 秘密鍵の間違い・未設定は、送る人が何度やり直しても通らない＝こちらの設定の問題
    return codes.some((c) => c === "invalid-input-secret" || c === "missing-input-secret") ? "config" : "ng";
  } catch {
    console.warn("Turnstile: Cloudflare への照会中にエラーが発生しました");
    return "ng";
  }
}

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

  // フォームの種類（指定が無ければお問い合わせ）
  const kind = body.form === undefined ? "contact" : body.form;
  const def = typeof kind === "string" && Object.hasOwn(FORMS, kind) ? FORMS[kind] : null;
  if (!def) return json({ error: "不正なリクエストです" }, 400);

  const missing = def.required.filter((k) => typeof body[k] !== "string" || body[k].trim() === "");
  if (missing.length) return json({ error: "必須項目が不足しています", fields: missing }, 400);

  const tooLong = Object.keys(def.labels).filter(
    (k) => typeof body[k] === "string" && body[k].length > (MAX_LENGTH[k] ?? 300));
  if (tooLong.length) return json({ error: "入力が長すぎる項目があります", fields: tooLong }, 400);

  const badChoice = Object.entries(def.choices || {}).filter(
    ([k, list]) => typeof body[k] === "string" && body[k].trim() !== "" && !list.includes(body[k].trim())).map(([k]) => k);
  if (badChoice.length) return json({ error: "選択肢にない値があります", fields: badChoice }, 400);

  // 返信先（reply_to）にそのまま使うため、形式外・制御文字入りは受け付けない
  const email = body.email.trim();
  if (!EMAIL_PATTERN.test(email)) return json({ error: "メールアドレスの形式が正しくありません", fields: ["email"] }, 400);

  // 迷惑送信対策（秘密鍵が設定されているときだけ確かめる）
  if (env.TURNSTILE_SECRET_KEY) {
    const result = await verifyTurnstile(body.turnstileToken, env.TURNSTILE_SECRET_KEY.trim(), request);
    if (result === "config") {
      console.error("Turnstile: 秘密鍵（TURNSTILE_SECRET_KEY）が正しくありません。公開先（Cloudflare か Vercel）の環境変数を確かめてください");
      return json({ error: "送信の確認が正しく設定されていません" }, 503);
    }
    if (result !== "ok") return json({ error: "送信の確認ができませんでした", code: "turnstile" }, 400);
  }

  const apiKey = env.RESEND_API_KEY;
  if (!apiKey) return json({ error: "メール送信が未設定です" }, 503);
  const to = (env.CONTACT_TO || DEFAULT_TO).trim();

  const lines = Object.keys(def.labels)
    .filter((k) => typeof body[k] === "string" && body[k].trim() !== "")
    .map((k) => {
      const v = k === "lang" ? (body.lang === "en" ? "英語版" : "日本語版") : body[k].trim();
      return `${def.labels[k]}: ${v}`;
    });

  // 同じ内容の送信は、24時間以内なら1通だけ届ける（Resend の Idempotency-Key）。
  // 画面のエラーで何度も送り直されたとき、同じお問い合わせが重複して届かないようにする
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(lines)));
  const idempotencyKey = `${kind}-${[...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join("")}`;

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      },
      body: JSON.stringify({
        from: env.CONTACT_FROM || "株式会社フォレスト ホームページ <onboarding@resend.dev>",
        to: [to],
        reply_to: email,
        subject: def.subject(body),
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
