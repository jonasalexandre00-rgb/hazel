// Ponto de entrada único dos agentes da Hazel: /agentes/<nome>
// Rotas dos agentes exigem a chave do projeto. Rotas da Nuvemshop são chamadas pela plataforma
// (instalação pelo navegador e webhooks assinados com HMAC).
import { cors, json } from "./_shared/base.ts";
import { handler as classificar } from "./classificar.ts";
import { handler as envio } from "./envio.ts";
import { handler as marketplace } from "./marketplace.ts";
import { handler as regras } from "./regras.ts";
import { nuvemshop } from "./nuvemshop.ts";
import { handler as revisao } from "./revisao.ts";

const rotas: Record<string, (r: Request) => Promise<Response>> = { classificar, envio, marketplace, regras };
// Chaves públicas do projeto (anon legada e publicável) e a de serviço. As públicas já ficam no front-end.
const chaves = [
  Deno.env.get("SUPABASE_ANON_KEY"), Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"), Deno.env.get("HAZEL_CHAVES_PUBLICAS"),
  "sb_publishable_jqQGLws_4UKmdVyNYs2WFg_CZGb7tgP",
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im1pZ2psbXpjZmtvZGF1eGV5bGx2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcyOTg3MzAsImV4cCI6MjExMjg3NDczMH0.u98SUNwECsqZImdii5KMnHQXPu6lZpbgL0CtEhQhKuc",
].filter(Boolean) as string[];

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { ...cors, "Access-Control-Allow-Headers": cors["Access-Control-Allow-Headers"] + ", x-revisor-chave" } });
  const partes = new URL(req.url).pathname.split("/").filter(Boolean);
  const i = partes.indexOf("agentes");
  const nome = partes[i + 1] || "", sub = partes[i + 2] || "";
  try {
    if (nome === "nuvemshop") return await nuvemshop(req, sub);
    if (nome === "revisao") return await revisao(req); // protegida pela chave de revisor
    const h = rotas[nome];
    if (!h) return json({ erro: "Agente desconhecido.", agentes: Object.keys(rotas) }, 404);
    const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const apikey = req.headers.get("apikey") || "";
    if (!chaves.includes(auth) && !chaves.includes(apikey)) return json({ erro: "Chave de acesso ausente ou inválida." }, 401);
    return await h(req);
  } catch (e) {
    return json({ erro: "Falha interna do agente.", detalhe: String(e).slice(0, 300) }, 500);
  }
});
