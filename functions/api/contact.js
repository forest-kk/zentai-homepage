// Cloudflare Pages の入口。中身は Vercel と共通の api/contact.mjs。
import { handleContact } from "../../api/contact.mjs";

export const onRequestPost = ({ request, env }) => handleContact(request, env);
