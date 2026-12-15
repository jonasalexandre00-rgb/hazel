// Integração com a Nuvemshop: instalação (OAuth), webhooks de produto e webhooks obrigatórios de privacidade (LGPD).
import { auditar, db, json } from "./_shared/base.ts";
import { classificarAnuncio } from "./classificar.ts";

const API = "https://api.nuvemshop.com.br/v1";
// A Nuvemshop pede "Nome do app (contato)" no User-Agent; o contato fica no segredo NUVEMSHOP_USER_AGENT.
const UA = () => Deno.env.get("NUVEMSHOP_USER_AGENT") || "Hazel";
const BASE_FN = "https://migjlmzcfkodauxeyllv.supabase.co/functions/v1/agentes/nuvemshop";

const semHtml = (s: string) => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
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
    titulo: texto(p.name) || `Produto ${produtoId}`,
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

function pagina(titulo: string, msg: string, ok = true) {
  return new Response(
    `<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hazel</title>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 20px;color:#1d2433">
<h1 style="font-size:24px;color:${ok ? "#1f6f43" : "#a3341f"}">${titulo}</h1><p style="line-height:1.5">${msg}</p></body></html>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } },
  );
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
