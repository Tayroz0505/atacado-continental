// Ponte entre o site (index.html) e a API do OnLocker.
// A chave fica no segredo ONLOCKER_API_KEY do Supabase e nunca vai para o navegador.
// Só a dona da loja pode usar esta função: o login precisa ser o dela (DONA_ID). Outra conta recebe 403.
// Desde 07/12/2026 o OnLocker liberou consultas e comandos em /api/integration/* para a X-API-Key.

import { createClient } from "npm:@supabase/supabase-js@2";

// Id do usuário dona da loja (Supabase > Authentication > Users). Não é senha: sozinho não dá acesso.
const DONA_ID = "1bc554d6-064d-4516-b2d0-1a64e32d6cd6";

const BASE = "https://mdm.onlocker.com.br";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Id do aparelho (UUID) ou número de série (letras e números)
const ID_OU_SERIE = /^[0-9a-zA-Z-]{6,64}$/;

function json(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

function idValido(v: unknown): string | null {
  const s = String(v ?? "").trim();
  return ID_OU_SERIE.test(s) ? s : null;
}

function cpfValido(v: unknown): string | null {
  const s = String(v ?? "").replace(/\D/g, "");
  return s.length === 11 ? s : null;
}

function pagina(v: unknown, padrao: number, max: number): number {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : padrao;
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

// Confere se quem chamou é a dona da loja. Devolve a resposta de erro, ou null se pode seguir.
async function exigirDona(req: Request): Promise<Response | null> {
  const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ erro: "Faça login para usar o OnLocker." }, 401);
  let admin: ReturnType<typeof createClient>;
  try {
    admin = createClient(Deno.env.get("SUPABASE_URL")!, chaveServico(), { auth: { persistSession: false } });
  } catch (e) {
    return json({ erro: (e as Error).message }, 500);
  }
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data?.user) return json({ erro: "Login inválido ou expirado. Entre de novo." }, 401);
  if (data.user.id !== DONA_ID) return json({ erro: "Esta conta não tem acesso ao OnLocker." }, 403);
  return null;
}

async function chamar(
  chave: string,
  method: string,
  caminho: string,
  corpo?: unknown,
): Promise<{ status: number; dados: unknown }> {
  const r = await fetch(BASE + caminho, {
    method,
    headers: {
      "X-API-Key": chave,
      "Accept": "application/json",
      ...(corpo !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
  });
  const texto = await r.text();
  let dados: unknown;
  try {
    dados = JSON.parse(texto);
  } catch {
    dados = texto;
  }
  return { status: r.status, dados };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ erro: "Use POST." }, 405);

  const negado = await exigirDona(req);
  if (negado) return negado;

  const chave = Deno.env.get("ONLOCKER_API_KEY");
  if (!chave) {
    return json({ erro: "Segredo ONLOCKER_API_KEY não configurado no Supabase." }, 500);
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return json({ erro: "Corpo da requisição inválido." }, 400);
  }

  // Lista fechada de ações. Apagar aparelho (wipe) não está aqui de propósito.
  let resultado: { status: number; dados: unknown };
  try {
    switch (body?.acao) {
      case "modelos":
        resultado = await chamar(chave, "GET", "/api/integration/contract-schema");
        break;
      case "status-cliente": {
        const cpf = cpfValido(body.cpf);
        if (!cpf) return json({ erro: "CPF inválido." }, 400);
        resultado = await chamar(chave, "GET", `/api/integration/customer-status/${cpf}`);
        break;
      }
      case "pre-contrato":
        resultado = await chamar(chave, "POST", "/api/integration/contract-intake", body.dados ?? {});
        break;

      // ----- Consultas (liberadas em 07/12/2026) -----
      case "dispositivos":
      case "aparelhos": {
        const q = new URLSearchParams({
          page: String(pagina(body.page, 1, 1000)),
          limit: String(pagina(body.limit, 100, 200)),
        });
        if (body.status) q.set("status", String(body.status).slice(0, 30));
        if (body.serial) q.set("serial", String(body.serial).slice(0, 64));
        resultado = await chamar(chave, "GET", `/api/integration/devices?${q}`);
        break;
      }
      case "aparelho": {
        const id = idValido(body.id);
        if (!id) return json({ erro: "Aparelho inválido." }, 400);
        resultado = await chamar(chave, "GET", `/api/integration/devices/${encodeURIComponent(id)}`);
        break;
      }
      case "contrato-aparelho": {
        const id = idValido(body.id);
        if (!id) return json({ erro: "Aparelho inválido." }, 400);
        resultado = await chamar(chave, "GET", `/api/integration/devices/${encodeURIComponent(id)}/contract`);
        break;
      }
      case "clientes": {
        const q = new URLSearchParams({
          page: String(pagina(body.page, 1, 1000)),
          limit: String(pagina(body.limit, 100, 200)),
        });
        if (body.search) q.set("search", String(body.search).slice(0, 80));
        resultado = await chamar(chave, "GET", `/api/integration/customers?${q}`);
        break;
      }
      case "cliente-cpf": {
        const cpf = cpfValido(body.cpf);
        if (!cpf) return json({ erro: "CPF inválido." }, 400);
        resultado = await chamar(chave, "GET", `/api/integration/customers/cpf/${cpf}`);
        break;
      }
      case "contrato-cpf": {
        const cpf = cpfValido(body.cpf);
        if (!cpf) return json({ erro: "CPF inválido." }, 400);
        resultado = await chamar(chave, "GET", `/api/integration/contracts/latest/${cpf}`);
        break;
      }

      // ----- Comandos (o OnLocker precisa ativar o módulo de comandos da loja) -----
      case "bloquear": {
        const id = idValido(body.deviceId);
        if (!id) return json({ erro: "Aparelho inválido." }, 400);
        const corpo: Record<string, string> = {
          message: String(body.message ?? "Aparelho bloqueado por pendência financeira. Procure a loja.").slice(0, 200),
        };
        resultado = await chamar(chave, "POST", `/api/integration/devices/${encodeURIComponent(id)}/lock`, corpo);
        break;
      }
      case "desbloquear": {
        const id = idValido(body.deviceId);
        if (!id) return json({ erro: "Aparelho inválido." }, 400);
        resultado = await chamar(chave, "POST", `/api/integration/devices/${encodeURIComponent(id)}/unlock`, {});
        break;
      }
      case "localizar": {
        const id = idValido(body.deviceId);
        if (!id) return json({ erro: "Aparelho inválido." }, 400);
        resultado = await chamar(chave, "POST", `/api/integration/devices/${encodeURIComponent(id)}/locate`, {});
        break;
      }
      default:
        return json({ erro: "Ação não permitida." }, 400);
    }
  } catch (_e) {
    return json({ erro: "Não consegui falar com o OnLocker agora." }, 502);
  }

  const ok = resultado.status >= 200 && resultado.status < 300;
  return json(resultado, ok ? 200 : 502);
});
