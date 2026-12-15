// Agente de regras: confere as fontes oficiais e registra mudanças para revisão humana.
// Nunca altera regra nem categoria aprovada: só abre um item "pendente_revisao".
import { auditar, cors, db, json } from "./_shared/base.ts";

async function sha256(txt: string) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

function textoUtil(corpo: string, tipo: string) {
  if (tipo.includes("json")) {
    try { const j = JSON.parse(corpo); return String(j?.article?.body ?? corpo).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); } catch { /* segue */ }
  }
  if (tipo.includes("pdf")) return corpo; // compara os bytes do PDF
  return corpo
    .replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);
  const sb = db();
  const { data: fontes, error } = await sb.from("fontes_monitoradas").select("*").eq("ativa", true).order("id");
  if (error) return json({ erro: error.message }, 500);
  const relatorio: unknown[] = [];
  for (const f of fontes || []) {
    try {
      const r = await fetch(f.url, { headers: { "User-Agent": "Hazel-AgenteDeRegras/1.0 (monitoramento de normas públicas)" }, redirect: "follow" });
      const tipo = r.headers.get("content-type") || "";
      const corpo = await r.text();
      const util = textoUtil(corpo, tipo);
      const hash = await sha256(util);
      const mudou = !!f.ultimo_hash && f.ultimo_hash !== hash && r.ok;
      if (mudou) {
        await sb.from("mudancas_detectadas").insert({ fonte_id: f.id, hash_anterior: f.ultimo_hash, hash_novo: hash, trecho: util.slice(0, 1500) });
        await auditar(sb, "Agente de regras", "Mudança detectada em fonte oficial (aguarda revisão)", f.nome);
      }
      await sb.from("fontes_monitoradas").update({ ultimo_hash: r.ok ? hash : f.ultimo_hash, ultima_verificacao: new Date().toISOString(), ultimo_status: r.status }).eq("id", f.id);
      relatorio.push({ fonte: f.nome, status_http: r.status, situacao: !r.ok ? "fora do ar ou bloqueada" : !f.ultimo_hash ? "linha de base registrada" : mudou ? "MUDOU — aguardando revisão humana" : "sem mudança" });
    } catch (err) {
      await sb.from("fontes_monitoradas").update({ ultima_verificacao: new Date().toISOString(), ultimo_status: 0 }).eq("id", f.id);
      relatorio.push({ fonte: f.nome, situacao: "erro: " + String(err).slice(0, 120) });
    }
  }
  return json({ verificado_em: new Date().toISOString(), relatorio, regra: "Mudanças viram itens 'pendente_revisao'. Nenhuma regra aprovada é alterada automaticamente." });
};
