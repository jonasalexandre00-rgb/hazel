// Agente classificador da Hazel: lê o anúncio (texto e, se houver, foto do rótulo) e diz
// se é carga perigosa, qual número ONU, e o que a ONU, a ANTT, a ANAC, os Correios e os marketplaces dizem.
import { auditar, base, candidatos, cors, db, enquadramento, extrairDados, json } from "./_shared/base.ts";
import { decidirEnvio } from "./_shared/envio.ts";

const MODELO = "claude-sonnet-5-5";

export type Entrada = {
  titulo: string; descricao?: string;
  imagem_base64?: string; imagem_tipo?: string;   // foto do rótulo (câmera)
  respostas?: Record<string, string>;              // respostas às perguntas da rodada anterior
  loja?: { plataforma: "nuvemshop" | "bling" | "manual"; id_externo: string; nome?: string };
  produto_id_externo?: string; salvar?: boolean;
};

async function perguntarIA(e: Entrada, cands: ReturnType<typeof candidatos>["lista"], dados: unknown) {
  const chave = Deno.env.get("ANTHROPIC_API_KEY");
  if (!chave) return null;
  const listaTxt = cands.map((c) =>
    `${c.un}: ${c.linhas[0].nome} | classe ${c.linhas[0].classe ?? "—"} | GE possíveis: ${c.linhas.map((l) => l.grupo_embalagem || "—").join("/")} | por que apareceu: ${c.motivos.join("; ")}`
  ).join("\n");
  const sistema = `Você é o classificador de carga perigosa da Hazel, especialista na regulamentação brasileira (Resolução ANTT 5.998/2022, RBAC 175 da ANAC, regras dos Correios) e no Regulamento Modelo da ONU.
Regras:
- Escolha o número ONU SOMENTE entre os candidatos listados, ou diga que não é carga perigosa, ou que faltam dados.
- Nunca invente número ONU, limite ou lei.
- Se a decisão depende de algo que o anúncio e a foto não mostram (ponto de fulgor, concentração, gás propelente, Wh), marque regulado = null e faça no máximo 2 perguntas curtas e práticas para um vendedor leigo.
- Leia a foto do rótulo quando houver: pictogramas, "inflamável", ml, Wh, mAh, número ONU, composição.
- Escreva em português do Brasil, simples.`;
  const usuario = `Anúncio:\nTítulo: ${e.titulo}\nDescrição: ${e.descricao || "(sem descrição)"}\n` +
    (e.respostas ? `Respostas do vendedor: ${JSON.stringify(e.respostas)}\n` : "") +
    `Dados extraídos do texto: ${JSON.stringify(dados)}\n\nCandidatos da Relação de Produtos Perigosos (ANTT):\n${listaTxt || "(nenhum candidato encontrado)"}`;
  const conteudo: unknown[] = [];
  if (e.imagem_base64) conteudo.push({ type: "image", source: { type: "base64", media_type: e.imagem_tipo || "image/jpeg", data: e.imagem_base64 } });
  conteudo.push({ type: "text", text: usuario });
  const ferramenta = {
    name: "registrar_classificacao",
    description: "Registra a classificação do anúncio.",
    input_schema: {
      type: "object",
      properties: {
        regulado: { type: ["boolean", "null"], description: "true = carga perigosa; false = não é; null = faltam dados" },
        un: { type: ["string", "null"], description: "Número ONU escolhido entre os candidatos, no formato UN1234" },
        grupo_embalagem: { type: ["string", "null"], enum: ["I", "II", "III", null] },
        confianca: { type: "number", minimum: 0, maximum: 1 },
        motivo: { type: "string", description: "Explicação curta para o vendedor" },
        perguntas: { type: "array", items: { type: "string" }, maxItems: 2 },
        lido_na_foto: { type: "string", description: "O que foi lido no rótulo, se houver foto" },
        aerossol_inflamavel: { type: ["boolean", "null"] },
      },
      required: ["regulado", "un", "confianca", "motivo", "perguntas"],
    },
  };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": chave, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: MODELO, max_tokens: 800, system: sistema,
      tools: [ferramenta], tool_choice: { type: "tool", name: "registrar_classificacao" },
      messages: [{ role: "user", content: conteudo }],
    }),
  });
  if (!r.ok) throw new Error(`IA respondeu ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  const uso = j.usage || {};
  const bloco = (j.content || []).find((b: { type: string }) => b.type === "tool_use");
  return bloco ? { ...bloco.input, _uso: uso } : null;
}

// O que define o grupo de embalagem muda com a classe de risco
function perguntaGrupo(classe: string | null) {
  const c = String(classe || "");
  if (c.startsWith("3")) return "Qual é o ponto de fulgor (está na FDS do fabricante)? Ele define o grupo de embalagem.";
  if (c.startsWith("8")) return "Qual é a concentração do produto e o que diz a FDS sobre corrosividade? Ela define o grupo de embalagem.";
  if (c.startsWith("5.1")) return "Qual é a concentração do oxidante (está na FDS)? Ela define o grupo de embalagem.";
  if (c.startsWith("6.1")) return "Qual é a toxicidade informada na FDS (seção 11)? Ela define o grupo de embalagem.";
  return "A FDS do fabricante (seção 14) informa o grupo de embalagem? Ele muda os limites de envio.";
}

export const handler = async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);
  let e: Entrada;
  try { e = await req.json(); } catch { return json({ erro: "Corpo da requisição não é JSON." }, 400); }
  if (!e?.titulo || typeof e.titulo !== "string") return json({ erro: "Informe pelo menos o título do anúncio." }, 400);
  if (e.imagem_base64 && e.imagem_base64.length > 7_000_000) return json({ erro: "Foto grande demais (máx. ~5 MB)." }, 413);
  return json(await classificarAnuncio(e));
};

export async function classificarAnuncio(e: Entrada) {
  const sb = db();
  const { antt, cats, produto } = await base(sb);
  const texto = `${e.titulo}\n${e.descricao || ""}\n${Object.values(e.respostas || {}).join(" ")}`;
  const dados = extrairDados(texto);
  const { lista } = candidatos(texto, antt, cats);

  let res: {
    regulado: boolean | null; un: string | null; grupo_embalagem: string | null; confianca: number; motivo: string;
    perguntas: string[]; lido_na_foto?: string; aerossol_inflamavel?: boolean | null;
  };
  let origem = "regras", modelo: string | null = null, uso: unknown = null, avisoIA: string | null = null;

  try {
    const ia = await perguntarIA(e, lista, dados);
    if (ia) {
      origem = "ia"; modelo = MODELO; uso = ia._uso;
      res = { regulado: ia.regulado, un: ia.un, grupo_embalagem: ia.grupo_embalagem ?? null, confianca: ia.confianca, motivo: ia.motivo, perguntas: ia.perguntas || [], lido_na_foto: ia.lido_na_foto, aerossol_inflamavel: ia.aerossol_inflamavel };
      // trava: número ONU tem que existir na Relação e estar entre os candidatos
      if (res.un && !lista.some((c) => c.un === res.un)) {
        avisoIA = `A IA indicou ${res.un}, que não estava entre os candidatos da base; a indicação foi descartada para revisão humana.`;
        res = { ...res, un: null, regulado: null, confianca: 0, perguntas: res.perguntas };
      }
    } else throw new Error("sem chave");
  } catch (err) {
    if (String(err).indexOf("sem chave") < 0) avisoIA = "A IA não respondeu; foi usada a classificação só por regras. " + String(err).slice(0, 200);
    const top = lista[0];
    if (top && top.score >= 30) {
      res = { regulado: true, un: top.un, grupo_embalagem: null, confianca: Math.min(0.9, top.score / 120), motivo: `Classificação por regras: ${top.motivos.join("; ")}.`, perguntas: [] };
    } else if (top && top.score < 12 && top.motivos.every((m) => m.startsWith("palavras do nome"))) {
      res = { regulado: false, un: null, grupo_embalagem: null, confianca: 0.5, motivo: `Não corresponde às categorias de carga perigosa do e-commerce. Uma palavra lembra "${top.linhas[0].nome}" (ONU ${top.un.slice(2)}), que só vale nessa forma específica.`, perguntas: [] };
    } else if (top) {
      res = { regulado: null, un: null, grupo_embalagem: null, confianca: 0.2, motivo: "Há indícios, mas não o bastante para decidir sem mais dados.", perguntas: ["Qual é a composição do produto (ou envie a foto do rótulo)?"] };
    } else {
      res = { regulado: false, un: null, grupo_embalagem: null, confianca: 0.6, motivo: "Nada no anúncio corresponde a produto da Relação da ANTT nem às categorias de carga perigosa do e-commerce.", perguntas: [] };
    }
  }

  const enq = res.un ? enquadramento(res.un, res.grupo_embalagem, antt, cats, produto) : null;
  const ge = res.grupo_embalagem || (enq?.antt?.opcoes_de_grupo.length === 1 ? enq.antt.opcoes_de_grupo[0] : null);
  if (enq && !res.grupo_embalagem && (enq.antt?.opcoes_de_grupo.length || 0) > 1)
    res.perguntas = [...res.perguntas, perguntaGrupo(enq.antt?.classe ?? null)].slice(0, 3);
  const envio = res.un ? decidirEnvio({
    un: res.un, grupo_embalagem: ge, conteudo_ml: dados.ml, conteudo_g: dados.g,
    wh: dados.wh ?? dados.wh_estimado, aerossol_inflamavel: res.aerossol_inflamavel ?? null,
  }, antt, cats) : null;

  const saida = {
    regulado: res.regulado, un: res.un, grupo_embalagem: ge, confianca: res.confianca, motivo: res.motivo,
    perguntas: res.perguntas, lido_na_foto: res.lido_na_foto || null, dados_extraidos: dados,
    enquadramento: enq, envio,
    candidatos: lista.slice(0, 6).map((c) => ({ un: c.un, nome: c.linhas[0].nome, classe: c.linhas[0].classe, score: c.score, motivos: c.motivos })),
    origem, modelo, aviso_ia: avisoIA,
    aviso: "Apoio à decisão. O expedidor continua responsável pela declaração. Regras em rascunho até aprovação humana.",
  };

  if (e.salvar && e.loja?.id_externo) {
    const { data: loja } = await sb.from("lojas").upsert({ plataforma: e.loja.plataforma, id_externo: e.loja.id_externo, nome: e.loja.nome }, { onConflict: "plataforma,id_externo" }).select("id").single();
    const { data: an } = await sb.from("anuncios").upsert({
      loja_id: loja?.id, id_externo: e.produto_id_externo || null, titulo: e.titulo, descricao: e.descricao || null, atualizado_em: new Date().toISOString(),
    }, { onConflict: "loja_id,id_externo" }).select("id").single();
    await sb.from("classificacoes").insert({
      anuncio_id: an?.id, regulado: res.regulado, un: res.un, classe: enq?.antt?.classe ?? null, grupo_embalagem: ge,
      categoria_id: enq?.categorias[0]?.id ?? null, confianca: res.confianca, motivo: res.motivo, perguntas: res.perguntas,
      fontes: enq ? [enq.antt?.fonte, ...(enq.categorias.map((c) => "Categoria " + c.nome))].filter(Boolean) : [],
      origem, modelo,
    });
    await auditar(sb, "Agente classificador", `Classificou anúncio (${res.un || (res.regulado === false ? "não regulado" : "faltam dados")})`, e.titulo);
  }
  return { ...saida, uso_ia: uso };
}
