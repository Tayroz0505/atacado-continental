// Sincronização diária: puxa os dados do OnLocker e guarda no Supabase
// (tabelas onlocker_dados e onlocker_sincronizacoes).
//
// Quem pode chamar (só a dona da loja, id em DONA_ID; qualquer outra conta recebe 403):
//  - o agendamento diário do banco (pg_cron), com o cabeçalho x-cron-token;
//  - o site, com o login da dona (botão "Sincronizar agora").
//
// A chave do OnLocker fica no segredo ONLOCKER_API_KEY e nunca vai para o navegador.
// Esta função só LÊ do OnLocker. Não bloqueia, não desbloqueia e não cria nada lá.
//
// Rotas usadas (todas em /api/integration, as únicas que a chave da loja libera):
//  contract-schema, devices (paginado), devices/{id}/contract, customers (paginado),
//  customer-status/{cpf}, contracts/latest/{cpf} e webhooks (só leitura).

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const BASE = "https://mdm.onlocker.com.br";
const LIMITE_CPFS = 500;
const POR_PAGINA = 200;
const MAX_PAGINAS = 25;
// Id do usuário dona da loja (Supabase > Authentication > Users). Não é senha: sozinho não dá acesso.
const DONA_ID = "1bc554d6-064d-4516-b2d0-1a64e32d6cd6";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function chaveServico(): string {
  const legado = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legado) return legado;
  try {
    const novas = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    const primeira = Object.values(novas)[0];
    if (typeof primeira === "string") return primeira;
  } catch { /* sem chaves novas */ }
  throw new Error("Chave de serviço do Supabase não encontrada.");
}

type Resposta = { status: number; dados: any };

async function pegar(chave: string, caminho: string): Promise<Resposta> {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const r = await fetch(BASE + caminho, {
      headers: { "X-API-Key": chave, "Accept": "application/json" },
    });
    const texto = await r.text();
    let dados: any;
    try { dados = JSON.parse(texto); } catch { dados = texto; }
    if (r.status === 429 && tentativa < 2) {
      await new Promise((ok) => setTimeout(ok, 1500 * (tentativa + 1)));
      continue;
    }
    return { status: r.status, dados };
  }
  return { status: 429, dados: null };
}

// "ok" quando veio; "sem_permissao" quando a chave não libera; senão o código do erro.
function situacao(r: Resposta): string {
  if (r.status >= 200 && r.status < 300) return "ok";
  if (r.status === 403 || r.status === 401) return "sem_permissao";
  return `erro_${r.status}`;
}

function lista(dados: any): any[] {
  if (Array.isArray(dados)) return dados;
  for (const k of ["devices", "customers", "contracts", "data", "items", "results", "rows"]) {
    if (Array.isArray(dados?.[k])) return dados[k];
  }
  return [];
}

// Lê todas as páginas de uma lista (devices ou customers)
async function todasAsPaginas(chave: string, rota: string): Promise<{ sit: string; itens: any[] }> {
  const itens: any[] = [];
  for (let pagina = 1; pagina <= MAX_PAGINAS; pagina++) {
    const r = await pegar(chave, `${rota}?page=${pagina}&limit=${POR_PAGINA}`);
    const sit = situacao(r);
    if (sit !== "ok") return { sit, itens };
    const parte = lista(r.dados);
    itens.push(...parte);
    const total = Number(r.dados?.total);
    if (parte.length < POR_PAGINA || (Number.isFinite(total) && itens.length >= total)) break;
  }
  return { sit: "ok", itens };
}

// Os links de autocadastro vêm com um token que dá acesso ao formulário do cliente: não guardamos.
function semTokens(d: any): any {
  if (!d?.customer) return d;
  const { form_token: _a, last_form_token: _b, ...customer } = d.customer;
  return { ...d, customer };
}

// Faz as consultas de 4 em 4 para não estourar o limite do OnLocker
async function emLotes<T>(itens: T[], fn: (x: T) => Promise<Resposta>): Promise<Resposta[]> {
  const saida: Resposta[] = [];
  for (let i = 0; i < itens.length; i += 4) {
    saida.push(...await Promise.all(itens.slice(i, i + 4).map(fn)));
  }
  return saida;
}

type Linha = { tipo: string; chave: string; dados: unknown };

async function gravar(admin: SupabaseClient, userId: string, tipo: string, linhas: Linha[], agora: string, limpar = true) {
  if (linhas.length) {
    const rows = linhas.map((l) => ({ user_id: userId, tipo: l.tipo, chave: l.chave, dados: l.dados, atualizado_em: agora }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await admin.from("onlocker_dados").upsert(rows.slice(i, i + 500), { onConflict: "user_id,tipo,chave" });
      if (error) throw error;
    }
  }
  if (!limpar) return;
  // Tira o que sumiu do OnLocker (só roda quando a leitura daquele tipo deu certo por completo)
  const { error } = await admin.from("onlocker_dados").delete()
    .eq("user_id", userId).eq("tipo", tipo).lt("atualizado_em", agora);
  if (error) throw error;
}

async function sincronizarUsuario(admin: SupabaseClient, chave: string, userId: string, origem: string) {
  const { data: sinc, error: e0 } = await admin.from("onlocker_sincronizacoes")
    .insert({ user_id: userId, origem }).select("id").single();
  if (e0) throw e0;

  const agora = new Date().toISOString();
  const resumo: Record<string, unknown> = {};
  let erro = "";

  try {
    // 1) Loja, modelos de contrato e aparelhos disponíveis
    const sch = await pegar(chave, "/api/integration/contract-schema");
    resumo.loja = situacao(sch);
    if (resumo.loja === "ok") {
      const d = sch.dados ?? {};
      await gravar(admin, userId, "loja", [{ tipo: "loja", chave: "loja", dados: { store_id: d.store_id, store_name: d.store_name } }], agora);
      const modelos = lista(d.available_templates).map((m: any, i: number) => ({
        tipo: "modelo", chave: String(m.id ?? i),
        dados: { id: m.id, name: m.name, is_active: m.is_active, display_order: m.display_order },
      }));
      await gravar(admin, userId, "modelo", modelos, agora);
      const disp = lista(d.available_devices).map((a: any, i: number) => ({
        tipo: "aparelho_disponivel", chave: String(a.id ?? a.serial_number ?? a.imei ?? i), dados: a,
      }));
      await gravar(admin, userId, "aparelho_disponivel", disp, agora);
      resumo.modelos = modelos.length;
      resumo.aparelhos_disponiveis = disp.length;
    }

    // 2) Todos os aparelhos da loja (bateria, online, bloqueado, localização…)
    const ap = await todasAsPaginas(chave, "/api/integration/devices");
    resumo.aparelhos = ap.sit;
    const aparelhos: Linha[] = ap.itens.map((a: any, i: number) => ({
      tipo: "aparelho", chave: String(a.id ?? a.serial_number ?? a.imei ?? i), dados: a,
    }));
    if (ap.sit === "ok") {
      await gravar(admin, userId, "aparelho", aparelhos, agora);
      resumo.qtd_aparelhos = aparelhos.length;
    }

    // 3) Contrato e parcelas de cada aparelho
    if (ap.sit === "ok") {
      const comId = aparelhos.filter((l: any) => l.dados?.id != null);
      const resps = await emLotes(comId, (l: any) =>
        pegar(chave, `/api/integration/devices/${encodeURIComponent(String(l.dados.id))}/contract`));
      const contratos: Linha[] = [];
      let falhas = 0, sitCt = "ok";
      resps.forEach((r, j) => {
        const s = situacao(r);
        if (s !== "ok") { falhas++; sitCt = s; return; }
        if (r.dados?.contract) {
          contratos.push({
            tipo: "contrato_aparelho", chave: String(comId[j].dados.id),
            dados: { contract: r.dados.contract, installments: lista(r.dados.installments) },
          });
        }
      });
      await gravar(admin, userId, "contrato_aparelho", contratos, agora, !falhas);
      resumo.contratos = comId.length ? sitCt : "sem_aparelhos";
      resumo.qtd_contratos = contratos.length;
      if (falhas) resumo.contratos_falharam = falhas;
    }

    // 4) Todos os clientes da loja
    const cl = await todasAsPaginas(chave, "/api/integration/customers");
    const cpfsOnl = cl.itens.map((c: any) => String(c.cpf ?? ""));
    resumo.clientes = cl.sit;
    if (cl.sit === "ok") {
      const itens = cl.itens.map((c: any, i: number) => ({
        tipo: "cliente", chave: String(c.id ?? (String(c.cpf ?? "").replace(/\D/g, "") || i)), dados: c,
      }));
      await gravar(admin, userId, "cliente", itens, agora);
      resumo.qtd_clientes = itens.length;
    }

    // 5) Cadastro completo pelo CPF (clientes do site e do OnLocker) e o último contrato de cada um
    const { data: clientes, error: e1 } = await admin.from("clients").select("cpf").eq("user_id", userId);
    if (e1) throw e1;
    const cpfs = [...new Set([...(clientes ?? []).map((c: any) => String(c.cpf ?? "")), ...cpfsOnl].map((c) => c.replace(/\D/g, "")).filter((c) => c.length === 11))]
      .slice(0, LIMITE_CPFS);

    const st = await emLotes(cpfs, (cpf) => pegar(chave, `/api/integration/customer-status/${cpf}`));
    const porCpf: Linha[] = [];
    let falhasCpf = 0, sitCpf = "ok";
    st.forEach((r, j) => {
      const s = situacao(r);
      if (s === "ok") porCpf.push({ tipo: "cliente_cpf", chave: cpfs[j], dados: semTokens(r.dados) });
      else { falhasCpf++; sitCpf = s; }
    });
    // Se falhou parte, atualiza o que veio e mantém o resto como estava
    await gravar(admin, userId, "cliente_cpf", porCpf, agora, !falhasCpf);
    resumo.cpfs_consultados = porCpf.length;
    resumo.cpfs_com_cadastro = porCpf.filter((l: any) => l.dados?.found).length;
    if (falhasCpf) resumo.cpfs_falharam = falhasCpf;
    resumo.consulta_cpf = cpfs.length ? sitCpf : "sem_cpfs";

    // Último contrato pelo CPF (só dos clientes que existem no OnLocker)
    const cadastrados = porCpf.filter((l: any) => l.dados?.found).map((l) => l.chave);
    const ult = await emLotes(cadastrados, (cpf) => pegar(chave, `/api/integration/contracts/latest/${cpf}`));
    const ultimos: Linha[] = [];
    let falhasUlt = 0, sitUlt = "ok";
    ult.forEach((r, j) => {
      const s = situacao(r);
      if (s === "ok") ultimos.push({ tipo: "contrato_cpf", chave: cadastrados[j], dados: r.dados });
      else if (r.status !== 404) { falhasUlt++; sitUlt = s; }
    });
    await gravar(admin, userId, "contrato_cpf", ultimos, agora, !falhasUlt);
    resumo.ultimo_contrato = cadastrados.length ? sitUlt : "sem_clientes";

    // 6) Avisos automáticos (webhook): só lê se está configurado. O segredo, se vier, não é guardado.
    const wh = await pegar(chave, "/api/integration/webhooks");
    resumo.webhook = situacao(wh);
    if (resumo.webhook === "ok") {
      const w = wh.dados?.webhook ?? wh.dados?.data ?? wh.dados ?? {};
      resumo.webhook_campos = Object.keys(w);
      resumo.webhook_ligado = Boolean(w.url ?? w.webhook_url ?? w.endpoint);
      const ev = w.events ?? w.webhook_events ?? w.supported_events ?? wh.dados?.supported_events;
      if (Array.isArray(ev)) resumo.webhook_eventos = ev;
    }
  } catch (e) {
    erro = (e as Error)?.message ?? String(e);
  }

  const ok = !erro && resumo.loja === "ok";
  if (!erro && resumo.loja !== "ok") erro = `O OnLocker não respondeu como esperado (${resumo.loja}).`;
  await admin.from("onlocker_sincronizacoes")
    .update({ terminado_em: new Date().toISOString(), ok, resumo, erro })
    .eq("id", sinc.id);
  return { ok, resumo, erro };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const chave = Deno.env.get("ONLOCKER_API_KEY");
  if (!chave) return json({ erro: "Segredo ONLOCKER_API_KEY não configurado no Supabase." }, 500);

  let admin: SupabaseClient;
  try {
    admin = createClient(Deno.env.get("SUPABASE_URL")!, chaveServico(), { auth: { persistSession: false } });
  } catch (e) {
    return json({ erro: (e as Error).message }, 500);
  }

  // Quem está chamando? Só a dona da loja.
  let usuarios: string[] = [];
  let origem = "manual";
  const tokenCron = req.headers.get("x-cron-token");
  if (tokenCron) {
    const { data: valido } = await admin.rpc("onlocker_cron_ok", { t: tokenCron });
    if (valido !== true) return json({ erro: "Não autorizado." }, 401);
    origem = "agendada";
    usuarios = [DONA_ID];
  } else {
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ erro: "Faça login para sincronizar." }, 401);
    const { data, error } = await admin.auth.getUser(jwt);
    if (error || !data?.user) return json({ erro: "Login inválido ou expirado. Entre de novo." }, 401);
    if (data.user.id !== DONA_ID) return json({ erro: "Esta conta não tem acesso aos dados da loja." }, 403);
    usuarios = [data.user.id];
  }

  const resultados = [];
  for (const u of usuarios) {
    try {
      resultados.push(await sincronizarUsuario(admin, chave, u, origem));
    } catch (e) {
      resultados.push({ ok: false, erro: (e as Error)?.message ?? String(e) });
    }
  }
  const tudoOk = resultados.every((r) => r.ok);
  return json(origem === "manual" ? resultados[0] : { usuarios: resultados.length, ok: tudoOk }, tudoOk ? 200 : 502);
});
