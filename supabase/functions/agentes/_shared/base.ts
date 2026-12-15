// Base compartilhada dos agentes da Hazel.
// Tudo que o agente afirma sai da base regulatória do banco (Relação ANTT 5.998/2022 e categorias com fonte).
import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

export const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
}

export function db(): SupabaseClient {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

export const norm = (s: string) =>
  String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export type LinhaANTT = {
  un: string; nome: string; classe: string | null; risco_subsidiario: string | null;
  numero_risco: string | null; grupo_embalagem: string | null; provisoes_especiais: string | null;
  ql_veiculo: string | null; ql_embalagem_interna: string | null; fonte: string;
};
export type Categoria = {
  id: string; nome: string; exemplos: string; uns: string[]; termos: string[];
  correios: string; aereo: string | null; mercado_livre: string; shopee: string; observacao: string; status: string;
};

export type RegraProduto = {
  id: string; orgao: string; titulo: string; regra: string; nivel: string; fonte: string; fonte_url: string | null;
  categorias: string[]; status: string; lido_em: string; observacao: string | null;
};

let cache: { antt: LinhaANTT[]; cats: Categoria[]; produto: RegraProduto[]; t: number } | null = null;

export async function base(sb: SupabaseClient) {
  if (cache && Date.now() - cache.t < 10 * 60 * 1000) return cache;
  const antt: LinhaANTT[] = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await sb.from("antt_relacao")
      .select("un,nome,classe,risco_subsidiario,numero_risco,grupo_embalagem,provisoes_especiais,ql_veiculo,ql_embalagem_interna,fonte")
      .order("id").range(de, de + 999);
    if (error) throw error;
    antt.push(...(data as LinhaANTT[]));
    if (!data || data.length < 1000) break;
  }
  const { data: cats, error } = await sb.from("categorias").select("*");
  if (error) throw error;
  const { data: produto, error: e2 } = await sb.from("regras_produto").select("*").neq("status", "revogada");
  if (e2) throw e2;
  cache = { antt, cats: cats as Categoria[], produto: (produto || []) as RegraProduto[], t: Date.now() };
  return cache;
}

// Dados numéricos que o anúncio costuma trazer
export function extrairDados(texto: string) {
  const t = norm(texto).replace(/(\d)\.(\d{3})/g, "$1$2");
  const num = (re: RegExp) => { const m = t.match(re); return m ? parseFloat(m[1].replace(",", ".")) : null; };
  const mah = num(/(\d+(?:[.,]\d+)?)\s*mah\b/);
  const wh = num(/(\d+(?:[.,]\d+)?)\s*wh\b/);
  const litros = num(/(\d+(?:[.,]\d+)?)\s*(?:l|litros?)\b/);
  const ml = num(/(\d+(?:[.,]\d+)?)\s*ml\b/) ?? (litros != null ? litros * 1000 : null);
  const kg = num(/(\d+(?:[.,]\d+)?)\s*kg\b/);
  const g = num(/(\d+(?:[.,]\d+)?)\s*(?:g|gramas?)\b/) ?? (kg != null ? kg * 1000 : null);
  const alcool = num(/(\d+(?:[.,]\d+)?)\s*%\s*(?:de\s*)?alcool/) ?? num(/alcool\s*(\d+(?:[.,]\d+)?)\s*%/);
  const whEst = wh ?? (mah != null ? Math.round((mah * 3.7) / 100) / 10 : null);
  return { mah, wh, wh_estimado: wh == null && mah != null ? whEst : null, ml, g, alcool_pct: alcool };
}

// Busca de candidatos: número ONU citado, categorias de e-commerce e nome oficial em português
export function candidatos(texto: string, antt: LinhaANTT[], cats: Categoria[]) {
  const t = norm(texto);
  const pontos = new Map<string, number>();
  const motivo = new Map<string, string[]>();
  const add = (un: string, v: number, m: string) => {
    pontos.set(un, (pontos.get(un) || 0) + v);
    motivo.set(un, [...(motivo.get(un) || []), m]);
  };
  for (const m of t.matchAll(/\b(?:un|onu)\s?(\d{4})\b/g)) add("UN" + m[1], 100, "número ONU citado no anúncio");
  const catsAchadas: Categoria[] = [];
  for (const c of cats) {
    const termo = c.termos.find((w) => t.includes(norm(w)));
    if (termo) { catsAchadas.push(c); c.uns.forEach((u, i) => add(u, 30 - i * 2, `categoria "${c.nome}" (termo "${termo}")`)); }
  }
  if (/power ?bank|bateria externa|carregador portatil/.test(t)) add("UN3480", 40, "power bank é bateria de íon lítio avulsa");
  if (/(celular|smartphone|notebook|tablet|smartwatch|relogio|fone|camera|drone|caixa de som)/.test(t) && /(bateria|litio|mah|wh\b|recarregavel)/.test(t))
    add("UN3481", 35, "aparelho com bateria de lítio");
  const stop = new Set(["para", "com", "sem", "kit", "unid", "unidade", "novo", "nova", "original", "promocao", "frete", "gratis", "cada", "tipo"]);
  const termos = [...new Set(t.split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !stop.has(w)))];
  const porUn = new Map<string, number>();
  for (const a of antt) {
    const n = norm(a.nome); let s = 0;
    for (const w of termos) if (n.includes(w)) s += w.length > 5 ? 3 : 2;
    if (s > (porUn.get(a.un) || 0)) porUn.set(a.un, s);
  }
  for (const [un, s] of porUn) if (s >= 3) add(un, s, "palavras do nome oficial na Relação ANTT");
  const lista = [...pontos.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    .map(([un, score]) => ({ un, score, motivos: motivo.get(un) || [], linhas: antt.filter((a) => a.un === un) }))
    .filter((c) => c.linhas.length);
  return { lista, catsAchadas };
}

// Monta as "leis" que se aplicam a um número ONU, cada uma com a fonte
export function enquadramento(un: string, ge: string | null, antt: LinhaANTT[], cats: Categoria[], produto: RegraProduto[] = []) {
  const linhas = antt.filter((a) => a.un === un);
  const linha = linhas.find((l) => !ge || l.grupo_embalagem === ge) || linhas[0];
  const cs = cats.filter((c) => c.uns.includes(un));
  const naoSujeito = linha?.ql_veiculo === "Não sujeito";
  return {
    onu: { numero: un.replace("UN", ""), fonte: "Regulamento Modelo da ONU (Orange Book); a Relação da ANTT usa os mesmos números" },
    antt: linha ? {
      nome: linha.nome, classe: linha.classe, risco_subsidiario: linha.risco_subsidiario, numero_risco: linha.numero_risco, grupo_embalagem: linha.grupo_embalagem,
      provisoes_especiais: linha.provisoes_especiais, quantidade_limitada_por_veiculo: linha.ql_veiculo,
      quantidade_limitada_por_embalagem_interna: linha.ql_embalagem_interna,
      opcoes_de_grupo: linhas.map((l) => l.grupo_embalagem).filter(Boolean),
      nao_sujeito_rodoviario: naoSujeito, fonte: linha.fonte,
    } : null,
    // Leis de venda e de produto (ANVISA, PF, Exército, MAPA, ANATEL, INMETRO, CONAMA, ECA, CONTRAN) ligadas às categorias
    venda_e_produto: produto.filter((r) => r.categorias.some((id) => cs.some((c) => c.id === id)))
      .map((r) => ({ id: r.id, orgao: r.orgao, titulo: r.titulo, regra: r.regra, nivel: r.nivel, fonte: r.fonte, fonte_url: r.fonte_url, observacao: r.observacao, status: r.status, lido_em: r.lido_em })),
    categorias: cs.map((c) => ({
      id: c.id, nome: c.nome, status: c.status, observacao: c.observacao,
      correios: c.correios, aereo_rbac175: c.aereo, mercado_livre: c.mercado_livre, shopee: c.shopee,
    })),
  };
}

export async function auditar(sb: SupabaseClient, quem: string, acao: string, objeto?: string) {
  await sb.from("auditoria").insert({ quem, acao, objeto: objeto?.slice(0, 300) });
}
