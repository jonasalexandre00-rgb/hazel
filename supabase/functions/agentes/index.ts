// Ponto de entrada único dos agentes da Hazel: /agentes/<nome>
import { cors, json } from "./_shared/base.ts";
import { handler as classificar } from "./classificar.ts";
import { handler as envio } from "./envio.ts";
import { handler as marketplace } from "./marketplace.ts";
import { handler as regras } from "./regras.ts";

const rotas: Record<string, (r: Request) => Promise<Response>> = { classificar, envio, marketplace, regras };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const nome = new URL(req.url).pathname.split("/").filter(Boolean).pop() || "";
  const h = rotas[nome];
  if (!h) return json({ erro: "Agente desconhecido. Use /agentes/classificar, /envio, /marketplace ou /regras.", agentes: Object.keys(rotas) }, 404);
  try { return await h(req); } catch (e) { return json({ erro: "Falha interna do agente.", detalhe: String(e).slice(0, 300) }, 500); }
});
