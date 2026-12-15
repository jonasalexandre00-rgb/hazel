// Agente de envio: por onde o pacote pode ir (Correios, Loggi, transportadora habilitada, carga aérea).
import { base, cors, db, json } from "./_shared/base.ts";
import { decidirEnvio, PedidoEnvio } from "./_shared/envio.ts";

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);
  let p: PedidoEnvio;
  try { p = await req.json(); } catch { return json({ erro: "Corpo da requisição não é JSON." }, 400); }
  if (!p?.un) return json({ erro: "Informe o número ONU (ex.: UN1266)." }, 400);
  p.un = p.un.toUpperCase().replace(/^ONU\s?/, "UN").replace(/^(\d{4})$/, "UN$1").replace(/\s/g, "");
  const { antt, cats } = await base(db());
  const r = decidirEnvio(p, antt, cats);
  return json(r, "erro" in r ? 404 : 200);
};
