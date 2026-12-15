// Integração com a Nuvemshop: instalação (OAuth), webhooks de produto e webhooks obrigatórios de privacidade (LGPD).
import { auditar, base, db, enquadramento, extrairDados, json } from "./_shared/base.ts";
import { decidirEnvio } from "./_shared/envio.ts";
import { classificarAnuncio } from "./classificar.ts";

const API = "https://api.nuvemshop.com.br/v1";
// A Nuvemshop pede "Nome do app (contato)" no User-Agent; o contato fica no segredo NUVEMSHOP_USER_AGENT.
const UA = () => Deno.env.get("NUVEMSHOP_USER_AGENT") || "Hazel";
const BASE_FN = "https://migjlmzcfkodauxeyllv.supabase.co/functions/v1/agentes/nuvemshop";

// A Nuvemshop manda a descrição em HTML com acentos codificados (&oacute;, &atilde;, &#233;...).
const ENT: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", ordm: "º", ordf: "ª", deg: "°", sup2: "²", sup3: "³", micro: "µ", ndash: "–", mdash: "—",
};
for (const [l, b] of Object.entries({ a: "a", e: "e", i: "i", o: "o", u: "u", A: "A", E: "E", I: "I", O: "O", U: "U" }))
  Object.assign(ENT, { [l + "acute"]: (b + "\u0301").normalize("NFC"), [l + "grave"]: (b + "\u0300").normalize("NFC"), [l + "circ"]: (b + "\u0302").normalize("NFC"), [l + "tilde"]: (b + "\u0303").normalize("NFC"), [l + "uml"]: (b + "\u0308").normalize("NFC") });
Object.assign(ENT, { ccedil: "ç", Ccedil: "Ç" });
export const decodificar = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
  .replace(/&([a-z]+\d?);/gi, (m, n) => ENT[n] ?? m);
const semHtml = (s: string) => decodificar(String(s || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
const texto = (v: unknown) =>
  typeof v === "string" ? v : v && typeof v === "object" ? String((v as Record<string, string>).pt ?? Object.values(v as Record<string, string>)[0] ?? "") : "";

async function api(loja: { id_externo: string; access_token: string }, caminho: string, init: RequestInit = {}) {
  const r = await fetch(`${API}/${loja.id_externo}${caminho}`, {
    ...init,
    headers: { "Authentication": `bearer ${loja.access_token}`, "User-Agent": UA(), "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (!r.ok) throw new Error(`Nuvemshop ${caminho} respondeu ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function classificarProduto(storeId: string, produtoId: string) {
  const sb = db();
  const { data: loja } = await sb.from("lojas").select("id_externo,access_token,nome,ativa").eq("plataforma", "nuvemshop").eq("id_externo", storeId).single();
  if (!loja?.access_token || !loja.ativa) return;
  const p = await api(loja, `/products/${produtoId}`);
  await classificarAnuncio({
    titulo: decodificar(texto(p.name)) || `Produto ${produtoId}`,
    descricao: semHtml(texto(p.description)).slice(0, 4000),
    loja: { plataforma: "nuvemshop", id_externo: storeId, nome: loja.nome || undefined },
    produto_id_externo: String(produtoId), salvar: true,
  });
}

async function hmac(segredo: string, corpo: string) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(corpo)));
  return { hex: [...sig].map((b) => b.toString(16).padStart(2, "0")).join(""), b64: btoa(String.fromCharCode(...sig)) };
}

// O Supabase entrega HTML de Edge Function como texto puro; por isso a página fica no GitHub Pages.
function pagina(titulo: string, msg: string, ok = true) {
  const u = new URL("https://jonasalexandre00-rgb.github.io/hazel/instalado.html");
  u.searchParams.set("ok", ok ? "1" : "0"); u.searchParams.set("t", titulo); u.searchParams.set("m", msg);
  return new Response(null, { status: 302, headers: { Location: u.toString() } });
}


// Token de sessão do admin (Nexo): JWT HS256 assinado com o Client Secret do app.
async function verificarSessao(req: Request, segredo: string): Promise<string | null> {
  const tok = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  const partes = tok.split(".");
  if (partes.length !== 3) return null;
  const b64u = (s: string) => s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(segredo), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const sig = Uint8Array.from(atob(b64u(partes[2])), (c) => c.charCodeAt(0));
  const ok = await crypto.subtle.verify("HMAC", k, sig, new TextEncoder().encode(partes[0] + "." + partes[1]));
  if (!ok) return null;
  // deno-lint-ignore no-explicit-any
  const p: any = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64u(partes[1])), (c) => c.charCodeAt(0))));
  if (p.exp && Date.now() / 1000 > p.exp + 60) return null;
  const id = p.storeId ?? p.store_id ?? p.user_id ?? p.store?.id ?? p.sub;
  if (id == null) console.log("Token de sessão sem id de loja; campos:", Object.keys(p).join(","));
  return id == null ? null : String(id);
}

async function painel(req: Request, segredo: string): Promise<Response> {
  const storeId = await verificarSessao(req, segredo);
  if (!storeId) return json({ erro: "Sessão inválida. Abra a Hazel pelo admin da Nuvemshop." }, 401);
  const sb = db();
  const { data: loja } = await sb.from("lojas").select("id,id_externo,nome,access_token,ativa").eq("plataforma", "nuvemshop").eq("id_externo", storeId).single();
  if (!loja?.ativa) return json({ erro: "Loja não conectada à Hazel. Instale o aplicativo de novo." }, 404);

  if (req.method === "POST") {
    // Conferir de novo: um produto ou todos
    const b = await req.json().catch(() => ({}));
    const ids: string[] = b.produto_id ? [String(b.produto_id)]
      : (await api(loja, "/products?per_page=200&fields=id")).map((p: { id: number }) => String(p.id));
    for (const id of ids) { try { await classificarProduto(storeId, id); } catch (e) { console.log("reclassificar", id, String(e)); } }
    await auditar(sb, "Painel Nuvemshop", `Conferência pedida pelo lojista (${ids.length} produto(s))`, `loja ${storeId}`);
  }

  const { antt, cats, produto } = await base(sb);
  const { data: anuncios } = await sb.from("anuncios").select("id,id_externo,titulo,descricao,atualizado_em").eq("loja_id", loja.id).order("atualizado_em", { ascending: false });
  const idsAn = (anuncios || []).map((a) => a.id);
  const { data: cls } = idsAn.length
    ? await sb.from("classificacoes").select("*").in("anuncio_id", idsAn).order("criado_em", { ascending: false })
    : { data: [] as Record<string, unknown>[] };
  const ultima = new Map<string, Record<string, unknown>>();
  for (const c of cls || []) if (!ultima.has(c.anuncio_id as string)) ultima.set(c.anuncio_id as string, c);
  const produtos = (anuncios || []).map((a) => {
    const c = ultima.get(a.id);
    const un = (c?.un as string) || null, ge = (c?.grupo_embalagem as string) || null;
    const dados = extrairDados(`${a.titulo}\n${a.descricao || ""}`);
    return {
      id: a.id_externo, titulo: a.titulo, atualizado_em: a.atualizado_em,
      regulado: c?.regulado ?? null, un, classe: c?.classe ?? null, grupo_embalagem: ge,
      confianca: c?.confianca ?? null, motivo: c?.motivo ?? null, perguntas: c?.perguntas ?? [], conferido_em: c?.criado_em ?? null,
      enquadramento: un ? enquadramento(un, ge, antt, cats, produto) : null,
      envio: un ? decidirEnvio({ un, grupo_embalagem: ge, conteudo_ml: dados.ml, conteudo_g: dados.g, wh: dados.wh ?? dados.wh_estimado }, antt, cats) : null,
    };
  });
  return json({ loja: { id: storeId, nome: loja.nome }, produtos, aviso: "Apoio à decisão. O expedidor continua responsável pela declaração. Regras em rascunho até aprovação humana." });
}

const segundoPlano = (p: Promise<unknown>) => {
  // deno-lint-ignore no-explicit-any
  const er = (globalThis as any).EdgeRuntime;
  if (er?.waitUntil) er.waitUntil(p.catch(() => {}));
  else p.catch(() => {});
};

export async function nuvemshop(req: Request, acao: string): Promise<Response> {
  const sb = db();
  const clientId = Deno.env.get("NUVEMSHOP_CLIENT_ID"), segredo = Deno.env.get("NUVEMSHOP_CLIENT_SECRET");

  if (acao === "auth") {
    const code = new URL(req.url).searchParams.get("code");
    if (!code) return pagina("Faltou o código de autorização", "Abra a instalação de novo pelo painel da Nuvemshop.", false);
    if (!clientId || !segredo) return pagina("Hazel ainda não configurada", "As credenciais do aplicativo não foram cadastradas no servidor.", false);
    const r = await fetch("https://www.nuvemshop.com.br/apps/authorize/token", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: clientId, client_secret: segredo, grant_type: "authorization_code", code }),
    });
    const t = await r.json().catch(() => ({}));
    if (!r.ok || !t.access_token) return pagina("Não foi possível concluir a instalação", "A Nuvemshop não aceitou a autorização. Tente instalar de novo em alguns minutos.", false);
    const storeId = String(t.user_id ?? t.store_id);
    const loja = { id_externo: storeId, access_token: t.access_token as string };
    let nome: string | null = null;
    try { const info = await api(loja, "/store"); nome = texto(info.name) || null; } catch { /* segue */ }
    await sb.from("lojas").upsert(
      { plataforma: "nuvemshop", id_externo: storeId, nome, access_token: t.access_token, escopo: t.scope, ativa: true, desinstalada_em: null },
      { onConflict: "plataforma,id_externo" },
    );
    for (const ev of ["product/created", "product/updated", "app/uninstalled"]) {
      try { await api(loja, "/webhooks", { method: "POST", body: JSON.stringify({ event: ev, url: `${BASE_FN}/webhook` }) }); } catch { /* já existe: segue */ }
    }
    await auditar(sb, "Integração Nuvemshop", "App instalado", `loja ${storeId}`);
    segundoPlano((async () => {
      const prods = await api(loja, "/products?per_page=50&fields=id");
      for (const p of prods) { try { await classificarProduto(storeId, String(p.id)); } catch { /* segue */ } }
    })());
    return pagina("Hazel instalada ✓", `Loja ${nome ?? storeId} conectada. A Hazel está conferindo os produtos já cadastrados e vai conferir cada produto novo ou alterado. Pode fechar esta janela.`);
  }

  if (acao === "painel") {
    if (!segredo) return json({ erro: "não configurado" }, 503);
    return await painel(req, segredo);
  }

  if (acao === "webhook" || acao === "privacidade") {
    const corpo = await req.text();
    if (!segredo) return json({ erro: "não configurado" }, 503);
    const assinatura = req.headers.get("x-linkedstore-hmac-sha256") || "";
    const { hex, b64 } = await hmac(segredo, corpo);
    if (assinatura !== hex && assinatura !== b64) return json({ erro: "assinatura inválida" }, 401);
    let ev: Record<string, unknown>;
    try { ev = JSON.parse(corpo); } catch { return json({ erro: "JSON inválido" }, 400); }
    const storeId = String(ev.store_id ?? "");
    const evento = String(ev.event ?? acao);
    if (evento === "product/created" || evento === "product/updated") {
      segundoPlano(classificarProduto(storeId, String(ev.id)));
    } else if (evento === "app/uninstalled") {
      await sb.from("lojas").update({ ativa: false, access_token: null, desinstalada_em: new Date().toISOString() }).eq("plataforma", "nuvemshop").eq("id_externo", storeId);
      await auditar(sb, "Integração Nuvemshop", "App desinstalado", `loja ${storeId}`);
    } else if (evento === "store/redact" || (acao === "privacidade" && "store_id" in ev && !("customer" in ev))) {
      await sb.from("lojas").delete().eq("plataforma", "nuvemshop").eq("id_externo", storeId);
      await auditar(sb, "Integração Nuvemshop", "Dados da loja apagados (LGPD store/redact)", `loja ${storeId}`);
    } else {
      await auditar(sb, "Integração Nuvemshop", "Pedido de privacidade de consumidor: a Hazel não guarda dados de consumidores", `loja ${storeId}`);
    }
    return json({ ok: true });
  }
  return json({ erro: "Rota da Nuvemshop desconhecida." }, 404);
}
