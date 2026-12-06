// Sincronização diária: puxa os dados do OnLocker e guarda no Supabase
// (tabelas onlocker_dados e onlocker_sincronizacoes).
//
// Quem pode chamar:
//  - o agendamento diário do banco (pg_cron), com o cabeçalho x-cron-token;
//  - o site, com o login do usuário (botão "Sincronizar agora").
//
// A chave do OnLocker fica no segredo ONLOCKER_API_KEY e nunca vai para o navegador.
// Esta função só LÊ do OnLocker. Não bloqueia, não desbloqueia e não cria nada lá.

import { createClient, SupabaseClient } from "npm:@supabase/supabase-js@2";

const BASE = "https://mdm.onlocker.com.br";
const LIMITE_CPFS = 500;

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
  for (const k of ["data", "items", "devices", "customers", "results", "rows"]) {
    if (Array.isArray(dados?.[k])) return dados[k];
  }
  return [];
}

type Linha = { tipo: string; chave: string; dados: unknown };

async function gravar(admin: SupabaseClient, userId: string, tipo: string, linhas: Linha[], agora: string) {
  if (linhas.length) {
    const rows = linhas.map((l) => ({ user_id: userId, tipo: l.tipo, chave: l.chave, dados: l.dados, atualizado_em: agora }));
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await admin.from("onlocker_dados").upsert(rows.slice(i, i + 500), { onConflict: "user_id,tipo,chave" });
      if (error) throw error;
    }
  }
  // Tira o que sumiu do OnLocker (só roda quando a leitura daquele tipo deu certo)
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

    // 2) Todos os aparelhos da loja (a chave atual ainda não libera; quando liberar, passa a vir sozinho)
    const aparelhos: Linha[] = [];
    let sitAparelhos = "ok";
    for (let pagina = 1; pagina <= 20; pagina++) {
      const r = await pegar(chave, `/api/devices?page=${pagina}&limit=200&status=all`);
      sitAparelhos = situacao(r);
      if (sitAparelhos !== "ok") break;
      const itens = lista(r.dados);
      itens.forEach((a: any, i: number) => aparelhos.push({
        tipo: "aparelho", chave: String(a.id ?? a.serial_number ?? a.imei ?? `${pagina}-${i}`), dados: a,
      }));
      if (itens.length < 200) break;
    }
    resumo.aparelhos = sitAparelhos;
    if (sitAparelhos === "ok") {
      await gravar(admin, userId, "aparelho", aparelhos, agora);
      resumo.qtd_aparelhos = aparelhos.length;
    }

    // 3) Todos os clientes da loja (idem: depende da permissão da chave)
    const cl = await pegar(chave, "/api/customers");
    resumo.clientes = situacao(cl);
    if (resumo.clientes === "ok") {
      const itens = lista(cl.dados).map((c: any, i: number) => ({
        tipo: "cliente", chave: String(c.id ?? (String(c.cpf ?? "").replace(/\D/g, "") || i)), dados: c,
      }));
      await gravar(admin, userId, "cliente", itens, agora);
      resumo.qtd_clientes = itens.length;
    }

    // 4) Situação no OnLocker de cada cliente do site (pelo CPF), com os contratos ativos dele
    const { data: clientes, error: e1 } = await admin.from("clients").select("cpf").eq("user_id", userId);
    if (e1) throw e1;
    const cpfs = [...new Set((clientes ?? []).map((c: any) => String(c.cpf ?? "").replace(/\D/g, "")).filter((c) => c.length === 11))]
      .slice(0, LIMITE_CPFS);
    const porCpf: Linha[] = [];
    let falhas = 0;
    let sitCpf = "ok";
    for (let i = 0; i < cpfs.length; i += 4) {
      const lote = cpfs.slice(i, i + 4);
      const resps = await Promise.all(lote.map((cpf) => pegar(chave, `/api/integration/customer-status/${cpf}`)));
      resps.forEach((r, j) => {
        const s = situacao(r);
        if (s === "ok") porCpf.push({ tipo: "cliente_cpf", chave: lote[j], dados: r.dados });
        else { falhas++; sitCpf = s; }
      });
    }
    if (!falhas) await gravar(admin, userId, "cliente_cpf", porCpf, agora);
    else if (porCpf.length) {
      // Falhou parte: atualiza o que veio e mantém o resto como estava
      const rows = porCpf.map((l) => ({ user_id: userId, tipo: l.tipo, chave: l.chave, dados: l.dados, atualizado_em: agora }));
      const { error } = await admin.from("onlocker_dados").upsert(rows, { onConflict: "user_id,tipo,chave" });
      if (error) throw error;
    }
    resumo.cpfs_consultados = porCpf.length;
    resumo.cpfs_com_cadastro = porCpf.filter((l: any) => l.dados?.found).length;
    if (falhas) resumo.cpfs_falharam = falhas;
    resumo.consulta_cpf = cpfs.length ? sitCpf : "sem_cpfs";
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

  // Quem está chamando?
  let usuarios: string[] = [];
  let origem = "manual";
  const tokenCron = req.headers.get("x-cron-token");
  if (tokenCron) {
    const { data: valido } = await admin.rpc("onlocker_cron_ok", { t: tokenCron });
    if (valido !== true) return json({ erro: "Não autorizado." }, 401);
    origem = "agendada";
    const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 100 });
    if (error) return json({ erro: error.message }, 500);
    usuarios = data.users.map((u) => u.id);
  } else {
    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!jwt) return json({ erro: "Faça login para sincronizar." }, 401);
    const { data, error } = await admin.auth.getUser(jwt);
    if (error || !data?.user) return json({ erro: "Login inválido ou expirado. Entre de novo." }, 401);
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
