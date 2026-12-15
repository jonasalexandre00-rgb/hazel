// Agente de envio: decide por onde o pacote pode ir, com a regra e a fonte de cada decisão.
import { Categoria, LinhaANTT } from "./base.ts";

export type PedidoEnvio = {
  un: string;
  grupo_embalagem?: string | null;
  conteudo_ml?: number | null;      // volume por frasco/embalagem interna
  conteudo_g?: number | null;       // massa por embalagem interna
  wh?: number | null;               // energia da bateria (íon lítio)
  aerossol_inflamavel?: boolean | null;
  embalagens_na_remessa?: number | null;
  baterias_por_aparelho?: number | null;
};

type Opcao = { canal: string; status: "permitido" | "com_condicoes" | "proibido" | "consultar"; regra: string; fonte: string };

const BAT_AVULSA = ["UN3480", "UN3090"];
const BAT_EQUIP = ["UN3481", "UN3091"];

function limiteEmbalagemInterna(q: string | null): { valor: number; unidade: "ml" | "g" } | null {
  if (!q) return null;
  const m = q.replace(",", ".").match(/([\d.]+)\s*(ml|l|kg|g)\b/i);
  if (!m) return null;
  const v = parseFloat(m[1]); const u = m[2].toLowerCase();
  if (u === "l") return { valor: v * 1000, unidade: "ml" };
  if (u === "kg") return { valor: v * 1000, unidade: "g" };
  return { valor: v, unidade: u as "ml" | "g" };
}

export function decidirEnvio(p: PedidoEnvio, antt: LinhaANTT[], cats: Categoria[]) {
  const linhas = antt.filter((a) => a.un === p.un);
  if (!linhas.length) return { erro: `O número ${p.un} não está na Relação de Produtos Perigosos da ANTT.` };
  const linha = linhas.find((l) => !p.grupo_embalagem || l.grupo_embalagem === p.grupo_embalagem) || linhas[0];
  const cat = cats.find((c) => c.uns.includes(p.un));
  const opcoes: Opcao[] = [];
  const marcacao: string[] = [];
  const pendencias: string[] = [];
  const fonteANTT = "Resolução ANTT 5.998/2022 (Relação de Produtos Perigosos e Parte 3)";
  const fonteCorreios = "Correios, página Proibições e Restrições (lida em 14/12/2026)";

  // ---------- Correios ----------
  if (BAT_EQUIP.includes(p.un)) {
    const emb = p.embalagens_na_remessa ?? null, bat = p.baterias_por_aparelho ?? null;
    if (emb != null && emb > 2) opcoes.push({ canal: "Correios", status: "proibido", regra: "Mais de 2 embalagens com aparelho de bateria de lítio na mesma remessa.", fonte: fonteCorreios });
    else if (bat != null && bat > 2) opcoes.push({ canal: "Correios", status: "proibido", regra: "Mais de 2 baterias instaladas por aparelho.", fonte: fonteCorreios });
    else {
      opcoes.push({ canal: "Correios (terrestre)", status: "com_condicoes", regra: "Até 2 embalagens por remessa, cada uma com no máximo 4 células ou 2 baterias instaladas no equipamento. Bateria danificada ou defeituosa é proibida.", fonte: fonteCorreios });
      if (emb == null || bat == null) pendencias.push("Quantas embalagens vão na remessa e quantas baterias há em cada aparelho.");
    }
    opcoes.push({ canal: "Correios (aéreo)", status: "proibido", regra: "As normas da ANAC não autorizam baterias instaladas por via aérea em mala postal; a encomenda segue por terrestre.", fonte: fonteCorreios + "; RBAC 175.13" });
  } else if (BAT_AVULSA.includes(p.un)) {
    opcoes.push({ canal: "Correios", status: "proibido", regra: "Pilhas e baterias de lítio avulsas: postagem proibida; pela via aérea em mala postal também não são autorizadas.", fonte: fonteCorreios });
  } else if (p.un === "UN1950") {
    if (p.aerossol_inflamavel === false) opcoes.push({ canal: "Correios (terrestre)", status: "com_condicoes", regra: "Aerossol não inflamável só pode ir por transporte terrestre.", fonte: fonteCorreios });
    else if (p.aerossol_inflamavel === true) opcoes.push({ canal: "Correios", status: "proibido", regra: "Aerossol inflamável é proibido (Lei Postal 6.538/1978).", fonte: fonteCorreios });
    else { opcoes.push({ canal: "Correios", status: "consultar", regra: "Depende de o gás propelente ser inflamável.", fonte: fonteCorreios }); pendencias.push("O aerossol usa gás inflamável (butano, propano)? Veja o rótulo ou a FDS."); }
  } else if (cat) {
    const proib = /^proibido/i.test(cat.correios);
    opcoes.push({ canal: "Correios", status: proib ? "proibido" : "consultar", regra: cat.correios, fonte: fonteCorreios });
  } else {
    opcoes.push({ canal: "Correios", status: "consultar", regra: "Produto sem regra específica na página dos Correios.", fonte: fonteCorreios });
  }

  // ---------- Loggi ----------
  if (linha.ql_veiculo === "Não sujeito") {
    opcoes.push({ canal: "Loggi", status: "consultar", regra: "A Relação da ANTT marca este produto como não sujeito ao regulamento rodoviário; confirmar com a Loggi.", fonte: "Central de Ajuda Loggi; " + fonteANTT });
  } else {
    opcoes.push({ canal: "Loggi", status: "proibido", regra: "A lista da Loggi inclui materiais perigosos, inflamáveis ou combustíveis entre os itens que não devem ser enviados.", fonte: "Central de Ajuda Loggi (artigos 115001987087 e 22494481264141)" });
  }

  // ---------- Transportadora habilitada para produto perigoso (rodoviário) ----------
  if (linha.ql_veiculo === "Não sujeito") {
    opcoes.push({ canal: "Transportadora rodoviária", status: "permitido", regra: "Não sujeito ao Regulamento do Transporte Rodoviário de Produtos Perigosos.", fonte: fonteANTT });
  } else if ((BAT_AVULSA.includes(p.un) || BAT_EQUIP.includes(p.un))) {
    if (p.wh != null && p.wh <= 100) {
      opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `PE 188: bateria de íon lítio até 100 Wh (célula até 20 Wh) fica dispensada das demais exigências se cumprir as condições (${p.wh} Wh informado).`, fonte: fonteANTT + ", Provisão Especial 188" });
      marcacao.push("Marca de bateria de lítio no volume (Figura 5.2 da ANTT).", "Capacidade em Wh informada no envoltório externo.");
    } else if (p.wh != null) {
      opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Acima de 100 Wh (${p.wh} Wh): não cabe na PE 188; aplicam-se as exigências completas para classe 9 (embalagem, rótulo, documento de transporte).`, fonte: fonteANTT });
      marcacao.push("Rótulo de risco classe 9 (baterias de lítio) e número ONU no volume.");
    } else {
      pendencias.push("Qual é a capacidade da bateria em Wh (ou mAh e tensão)?");
      opcoes.push({ canal: "Transportadora rodoviária", status: "consultar", regra: "Depende dos Wh da bateria (limite de 100 Wh da PE 188).", fonte: fonteANTT + ", Provisão Especial 188" });
    }
  } else {
    const lim = limiteEmbalagemInterna(linha.ql_embalagem_interna);
    const qtd = lim?.unidade === "ml" ? p.conteudo_ml : lim?.unidade === "g" ? p.conteudo_g : null;
    if (/277/.test(linha.ql_embalagem_interna || "")) {
      // PE 277 (aerossóis): até 1.000 mL por embalagem interna, 120 mL se o conteúdo for tóxico
      const ml = p.conteudo_ml;
      if (ml != null && ml <= 120) {
        opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Cabe em quantidade limitada pela PE 277: ${ml} mL por embalagem (limite de 120 mL mesmo se o conteúdo for tóxico). Por veículo: 333 kg se só inflamável, 1.000 kg nas demais composições, 20 kg se tóxico ou corrosivo.`, fonte: fonteANTT + ", Provisão Especial 277" });
        marcacao.push("Marca de quantidade limitada no volume (item 3.4.2 da ANTT).");
      } else if (ml != null && ml <= 1000) {
        opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Cabe em quantidade limitada pela PE 277: ${ml} mL por embalagem, limite de 1.000 mL (120 mL se o conteúdo for tóxico). Por veículo: 333 kg se só inflamável, 1.000 kg nas demais composições, 20 kg se tóxico ou corrosivo.`, fonte: fonteANTT + ", Provisão Especial 277" });
        marcacao.push("Marca de quantidade limitada no volume (item 3.4.2 da ANTT).");
        pendencias.push("O conteúdo do aerossol é tóxico? Se for, o limite cai para 120 mL por embalagem.");
      } else if (ml != null) {
        opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Acima de 1.000 mL por embalagem (${ml} mL): não cabe na quantidade limitada da PE 277; exigências completas.`, fonte: fonteANTT + ", Provisão Especial 277" });
        marcacao.push(`Rótulo de risco classe 2 e número ONU ${p.un.replace("UN", "")} no volume.`);
      } else {
        pendencias.push("Qual é o volume de cada frasco de aerossol (em mL)?");
        opcoes.push({ canal: "Transportadora rodoviária", status: "consultar", regra: "PE 277: quantidade limitada até 1.000 mL por embalagem (120 mL se tóxico).", fonte: fonteANTT + ", Provisão Especial 277" });
      }
    } else if (linha.ql_embalagem_interna === "ZERO") {
      opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: "Quantidade limitada por embalagem interna não se aplica (coluna 9 = ZERO): exigências completas, ou a dispensa por veículo se o peso bruto total ficar dentro da coluna 8.", fonte: fonteANTT + ", item 3.4" });
    } else if (lim && qtd != null) {
      if (qtd <= lim.valor) {
        opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Cabe em quantidade limitada por embalagem interna: ${qtd} ${lim.unidade} por frasco, limite ${linha.ql_embalagem_interna} (item 3.4.2).`, fonte: fonteANTT + ", item 3.4.2" });
        marcacao.push("Marca de quantidade limitada no volume (item 3.4.2 da ANTT).");
      } else {
        opcoes.push({ canal: "Transportadora rodoviária", status: "com_condicoes", regra: `Passa do limite por embalagem interna (${qtd} ${lim.unidade} > ${linha.ql_embalagem_interna}): exigências completas, salvo a dispensa por veículo da coluna 8.`, fonte: fonteANTT + ", item 3.4" });
        marcacao.push(`Rótulo de risco classe ${linha.classe} e número ONU ${p.un.replace("UN", "")} no volume.`);
      }
    } else {
      pendencias.push(`Qual é o conteúdo por frasco ou embalagem interna (limite da ANTT: ${linha.ql_embalagem_interna ?? "ver coluna 9"})?`);
      opcoes.push({ canal: "Transportadora rodoviária", status: "consultar", regra: `Limite por embalagem interna: ${linha.ql_embalagem_interna ?? "—"}; por veículo: ${linha.ql_veiculo ?? "—"} kg.`, fonte: fonteANTT });
    }
  }

  // ---------- Aéreo fora dos Correios ----------
  opcoes.push({ canal: "Carga aérea (fora dos Correios)", status: linha.ql_veiculo === "Não sujeito" ? "consultar" : "com_condicoes", regra: "Só por operador aéreo autorizado pela ANAC, com expedidor treinado e declaração de artigo perigoso (RBAC 175 e Instruções Técnicas da OACI).", fonte: "RBAC 175 (ANAC); IS 175-000A" });

  return {
    un: p.un, grupo_embalagem: linha.grupo_embalagem, classe: linha.classe,
    quantidade_limitada: { por_veiculo_kg: linha.ql_veiculo, por_embalagem_interna: linha.ql_embalagem_interna },
    opcoes, marcacao: [...new Set(marcacao)], pendencias,
    aviso: "Apoio à decisão. O expedidor continua responsável pela declaração. Regras em rascunho até aprovação humana.",
  };
}
