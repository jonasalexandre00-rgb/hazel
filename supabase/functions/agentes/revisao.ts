// Revisão humana das regras: só quem tem a chave de revisor (segredo HAZEL_REVISOR_CHAVE) aprova, volta a rascunho ou revoga.
// Os agentes nunca chamam esta rota; ela existe para o especialista.
import { auditar, cors, db, json } from "./_shared/base.ts";

async function chaveValida(req: Request) {
  const esperado = Deno.env.get("HAZEL_REVISOR_CHAVE");
  if (!esperado) return null;
  const enviado = req.headers.get("x-revisor-chave") || "";
  const h = async (s: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [a, b] = await Promise.all([h(esperado), h(enviado)]);
  let dif = 0; for (let i = 0; i < a.length; i++) dif |= a[i] ^ b[i];
  return dif === 0;
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { ...cors, "Access-Control-Allow-Headers": cors["Access-Control-Allow-Headers"] + ", x-revisor-chave" } });
  const ok = await chaveValida(req);
  if (ok === null) return json({ erro: "Revisão não configurada: crie o segredo HAZEL_REVISOR_CHAVE no Supabase." }, 503);
  if (!ok) return json({ erro: "Chave de revisor inválida." }, 401);
  const sb = db();

  if (req.method === "POST") {
    let b: { tipo?: string; id?: string; status?: string; revisor?: string };
    try { b = await req.json(); } catch { return json({ erro: "Corpo não é JSON." }, 400); }
    const tabela = b.tipo === "categoria" ? "categorias" : b.tipo === "produto" ? "regras_produto" : null;
    if (!tabela || !b.id || !["aprovada", "rascunho", "revogada"].includes(b.status || "")) return json({ erro: "Informe tipo (produto ou categoria), id e status (aprovada, rascunho ou revogada)." }, 400);
    const { data, error } = await sb.from(tabela).update({ status: b.status }).eq("id", b.id).select("id,status").single();
    if (error || !data) return json({ erro: "Regra não encontrada." }, 404);
    const quem = (b.revisor || "Revisor").slice(0, 60);
    await auditar(sb, quem, `Regra ${b.status} (${tabela})`, b.id);
    return json({ ok: true, ...data });
  }

  const [{ data: produto }, { data: categorias }, { data: historico }] = await Promise.all([
    sb.from("regras_produto").select("*").order("orgao"),
    sb.from("categorias").select("id,nome,uns,correios,aereo,mercado_livre,shopee,observacao,status").order("nome"),
    sb.from("auditoria").select("quem,acao,objeto,quando").like("acao", "Regra %").order("quando", { ascending: false }).limit(30),
  ]);
  return json({ produto, categorias, historico });
};
