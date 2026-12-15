// Agente de marketplace: o que cada plataforma diz sobre o produto, com a fonte.
import { base, cors, db, json, norm } from "./_shared/base.ts";

const FONTES: Record<string, string> = {
  mercado_livre: "Mercado Livre, Ajuda 1028 (Produtos proibidos), 1048, 2515 e 18913 — lidas em 14/12/2026",
  shopee: "Shopee, Política de Produtos Proibidos e Restritos (artigo 3304) e Central de Ajuda 174109 — lidas em 14/12/2026",
};

function nivel(txt: string) {
  const t = norm(txt);
  if (/fora da lista de produtos proibidos|nao aparece pelo nome|sem regra/.test(t)) return "sem_proibicao_explicita";
  if (/permite|permitid/.test(t) && /proib/.test(t)) return "depende_do_produto";
  if (/restrit/.test(t)) return "restrito";
  if (/proib/.test(t)) return "proibido";
  if (/permite|permitid/.test(t)) return "permitido";
  return "sem_proibicao_explicita";
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);
  let b: { un?: string; categoria_id?: string; plataforma?: "mercado_livre" | "shopee" | "todas" };
  try { b = await req.json(); } catch { return json({ erro: "Corpo da requisição não é JSON." }, 400); }
  const { cats } = await base(db());
  const lista = b.categoria_id ? cats.filter((c) => c.id === b.categoria_id) : b.un ? cats.filter((c) => c.uns.includes(b.un!.toUpperCase())) : [];
  if (!lista.length) return json({ erro: "Nenhuma categoria do catálogo para esse produto. Informe un ou categoria_id." }, 404);
  const plats = !b.plataforma || b.plataforma === "todas" ? ["mercado_livre", "shopee"] : [b.plataforma];
  return json({
    resultados: lista.map((c) => ({
      categoria: { id: c.id, nome: c.nome, status: c.status },
      plataformas: plats.map((p) => {
        const txt = p === "mercado_livre" ? c.mercado_livre : c.shopee;
        return { plataforma: p, nivel: nivel(txt), regra: txt, fonte: FONTES[p] };
      }),
    })),
    nao_cobertas: ["Amazon: classifica pelo próprio processo de Dangerous Goods (política global).", "Shein: política de vendedor em portal fechado, não consultada."],
  });
};
