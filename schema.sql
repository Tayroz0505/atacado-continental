-- Atacado Continental: tabelas do sistema no Supabase.
-- Rode este arquivo inteiro UMA vez no SQL Editor do projeto.
-- Todas as tabelas têm RLS ligado: só o usuário logado enxerga e altera os próprios dados.

create table if not exists public.devices (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  modelo text not null,
  capacidade text not null default '',
  cor text not null default '',
  imei text not null default '',
  serie text not null default '',
  bateria int check (bateria is null or bateria between 0 and 100),
  condicao text not null default '',
  acompanha text not null default '',
  custo_compra numeric(12,2) not null default 0,
  data_compra date,
  fornecedor text not null default '',
  status text not null default 'estoque' check (status in ('estoque','manutencao','vendido')),
  obs text not null default '',
  venda_valor numeric(12,2) not null default 0,
  venda_data date,
  created_at timestamptz not null default now()
);

create table if not exists public.clients (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nome text not null,
  cpf text not null default '',
  telefone text not null default '',
  email text not null default '',
  cidade text not null default '',
  endereco text not null default '',
  obs text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.maintenances (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  device_id text not null references public.devices(id) on delete cascade,
  data date not null,
  descricao text not null default '',
  custo numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.contracts (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_id text not null references public.clients(id),
  device_id text not null references public.devices(id),
  mensalidade numeric(12,2) not null check (mensalidade > 0),
  adiantadas int not null default 0 check (adiantadas >= 0),
  parcelas int not null check (parcelas between 1 and 60),
  inicio date not null,
  primeiro_venc date not null,
  obs text not null default '',
  status text not null default 'ativo' check (status in ('ativo','encerrado')),
  encerrado_em date,
  created_at timestamptz not null default now()
);

create table if not exists public.payments (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  contract_id text not null references public.contracts(id) on delete cascade,
  numero int not null,
  vencimento date not null,
  valor numeric(12,2) not null,
  pago_em date,
  valor_pago numeric(12,2) not null default 0,
  multa numeric(12,2) not null default 0,
  forma text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  nome_loja text not null default 'Atacado Continental',
  pix text not null default '',
  imposto_pct numeric(6,3) not null default 0.75,
  multa_dia_pct numeric(6,3) not null default 5,
  regua jsonb not null default '{"12": 5.5, "24": 6, "36": 6.5, "48": 7}',
  created_at timestamptz not null default now()
);

alter table public.devices enable row level security;
alter table public.clients enable row level security;
alter table public.maintenances enable row level security;
alter table public.contracts enable row level security;
alter table public.payments enable row level security;
alter table public.settings enable row level security;

drop policy if exists "dono acessa aparelhos" on public.devices;
create policy "dono acessa aparelhos" on public.devices for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa clientes" on public.clients;
create policy "dono acessa clientes" on public.clients for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa manutencoes" on public.maintenances;
create policy "dono acessa manutencoes" on public.maintenances for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa contratos" on public.contracts;
create policy "dono acessa contratos" on public.contracts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa parcelas" on public.payments;
create policy "dono acessa parcelas" on public.payments for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "dono acessa configuracoes" on public.settings;
create policy "dono acessa configuracoes" on public.settings for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- =====================================================================
-- OnLocker: sincronização diária (já aplicado no projeto em 06/12/2026)
-- A função supabase/functions/onlocker-sync puxa os dados do OnLocker e grava aqui.
-- Ela roda sozinha todo dia às 06:00 de Brasília (pg_cron "onlocker-sincronizar-diario"
-- chama a função por pg_net com a senha guardada no Vault como "onlocker_cron_token").
-- O site só lê estas tabelas.
-- =====================================================================

create table if not exists public.onlocker_dados (
  user_id uuid not null references auth.users(id) on delete cascade,
  tipo text not null,          -- loja, modelo, aparelho_disponivel, aparelho, cliente, cliente_cpf
  chave text not null,         -- id no OnLocker ou CPF
  dados jsonb not null default '{}'::jsonb,
  atualizado_em timestamptz not null default now(),
  primary key (user_id, tipo, chave)
);

create table if not exists public.onlocker_sincronizacoes (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  origem text not null default 'agendada' check (origem in ('agendada','manual')),
  iniciado_em timestamptz not null default now(),
  terminado_em timestamptz,
  ok boolean not null default false,
  resumo jsonb not null default '{}'::jsonb,
  erro text not null default ''
);

alter table public.onlocker_dados enable row level security;
alter table public.onlocker_sincronizacoes enable row level security;

drop policy if exists "dono le dados onlocker" on public.onlocker_dados;
create policy "dono le dados onlocker" on public.onlocker_dados for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "dono le sincronizacoes onlocker" on public.onlocker_sincronizacoes;
create policy "dono le sincronizacoes onlocker" on public.onlocker_sincronizacoes for select to authenticated
  using (user_id = (select auth.uid()));

-- ===== Estoque com detalhes do iPhone e e-mail do cliente (06/12/2026) =====
-- Para quem já tinha as tabelas criadas antes: adiciona as colunas novas.
alter table public.devices add column if not exists serie text not null default '';
alter table public.devices add column if not exists bateria int check (bateria is null or bateria between 0 and 100);
alter table public.devices add column if not exists condicao text not null default '';
alter table public.devices add column if not exists acompanha text not null default '';
alter table public.clients add column if not exists email text not null default '';

-- ===== Links de pagamento por modelo e imagem de como pagar (06/12/2026) =====
alter table public.settings add column if not exists links_modelo jsonb not null default '{}'::jsonb;
alter table public.settings add column if not exists imagem_cobranca text not null default '';

-- Pasta pública (Storage) para a imagem que vai junto na cobrança do WhatsApp.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cobranca', 'cobranca', true, 5242880, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;
drop policy if exists "cobranca: dono ve" on storage.objects;
create policy "cobranca: dono ve" on storage.objects for select to authenticated
  using (bucket_id = 'cobranca' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "cobranca: dono envia" on storage.objects;
create policy "cobranca: dono envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'cobranca' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "cobranca: dono troca" on storage.objects;
create policy "cobranca: dono troca" on storage.objects for update to authenticated
  using (bucket_id = 'cobranca' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'cobranca' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "cobranca: dono apaga" on storage.objects;
create policy "cobranca: dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'cobranca' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ===== Custos fixos da operação (07/12/2026) =====
-- Mensalidade do OnLocker, internet, contador etc. Entram no lucro líquido do Painel.
create table if not exists public.costs (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nome text not null,
  categoria text not null default '',
  valor numeric(12,2) not null default 0 check (valor >= 0),
  frequencia text not null default 'mensal' check (frequencia in ('mensal','anual')),
  dia_venc int check (dia_venc between 1 and 31),
  inicio date not null default current_date,
  fim date,
  obs text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists costs_user_idx on public.costs(user_id);
alter table public.costs enable row level security;
create policy "dono acessa custos" on public.costs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ============================================================
-- Lista de espera do site de iPhones (aba "Cadastrados" do painel)
-- O site público só consegue INSERIR; só a dona da conta lê, muda e apaga.
-- ============================================================
create table if not exists public.lista_espera (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (char_length(btrim(nome)) between 2 and 120),
  telefone text not null check (telefone ~ '^[0-9]{10,13}$'),
  cpf text not null default '' check (cpf ~ '^([0-9]{11})?$'),
  email text not null default '' check (char_length(email) <= 160),
  cidade text not null default '' check (char_length(cidade) <= 80),
  modelo text not null check (char_length(modelo) between 2 and 60),
  capacidade text not null default '' check (char_length(capacidade) <= 10),
  cor text not null default '' check (char_length(cor) <= 40),
  prazo_meses int check (prazo_meses in (12, 24, 36, 48)),
  mensalidade numeric(10,2) check (mensalidade >= 0 and mensalidade < 100000),
  obs text not null default '' check (char_length(obs) <= 500),
  origem text not null default 'site' check (char_length(origem) <= 40),
  status text not null default 'novo' check (status in ('novo','contatado','fechou','desistiu')),
  criado_em timestamptz not null default now()
);
create index if not exists lista_espera_criado_em_idx on public.lista_espera (criado_em desc);
alter table public.lista_espera enable row level security;
create policy "visitante entra na lista" on public.lista_espera for insert to anon, authenticated with check (status = 'novo');
create policy "dona le a lista" on public.lista_espera for select to authenticated using ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
create policy "dona atualiza a lista" on public.lista_espera for update to authenticated using ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
create policy "dona apaga da lista" on public.lista_espera for delete to authenticated using ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
grant insert on public.lista_espera to anon;
grant select, insert, update, delete on public.lista_espera to authenticated;

-- ============================================================
-- Contratos em PDF fixados na tela do cliente (09/12/2026)
-- Pasta privada: o arquivo só abre com o login da dona da conta.
-- client_id não tem chave estrangeira de propósito: restaurar um backup não pode apagar os contratos.
-- ============================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('contratos', 'contratos', false, 20971520, array['application/pdf'])
on conflict (id) do nothing;
drop policy if exists "contratos: dono ve" on storage.objects;
create policy "contratos: dono ve" on storage.objects for select to authenticated
  using (bucket_id = 'contratos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "contratos: dono envia" on storage.objects;
create policy "contratos: dono envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'contratos' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "contratos: dono apaga" on storage.objects;
create policy "contratos: dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'contratos' and (storage.foldername(name))[1] = (select auth.uid())::text);

create table if not exists public.contract_files (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  client_id text not null,
  nome text not null check (char_length(nome) between 1 and 200),
  caminho text not null unique,
  tamanho bigint not null default 0 check (tamanho >= 0),
  created_at timestamptz not null default now()
);
create index if not exists contract_files_user_idx on public.contract_files (user_id);
alter table public.contract_files enable row level security;
drop policy if exists "dono acessa contratos em pdf" on public.contract_files;
create policy "dono acessa contratos em pdf" on public.contract_files for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.contract_files from anon;
grant select, insert, update, delete on public.contract_files to authenticated;

-- ============================================================
-- Cobranças extras (12/12/2026)
-- Lembrete de cobranças de outros clientes (fora do aluguel de iPhone).
-- NÃO entra em balanço, lucro ou totais do sistema.
-- ============================================================
create table if not exists public.extras (
  id text primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nome text not null check (char_length(btrim(nome)) between 1 and 120),
  whatsapp text not null default '' check (char_length(whatsapp) <= 30),
  valor numeric(12,2) not null default 0 check (valor >= 0),
  cobrar_em date,
  motivo text not null default '' check (char_length(motivo) <= 200),
  recebido_em date,
  created_at timestamptz not null default now()
);
create index if not exists extras_user_idx on public.extras(user_id);
alter table public.extras enable row level security;
drop policy if exists "dono acessa cobrancas extras" on public.extras;
create policy "dono acessa cobrancas extras" on public.extras for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ============================================================
-- Preços do site de iPhones (12/12/2026)
-- O painel (Cadastrados > Editar preços do site) grava; o site lê.
-- Leitura pública (o site não tem login); gravação só pela dona da conta.
-- ============================================================
create table if not exists public.precos_site (
  modelo_id text primary key check (char_length(modelo_id) between 3 and 60),
  nome text not null check (char_length(nome) between 2 and 60),
  ordem int not null default 0,
  p12 numeric(10,2) not null check (p12 > 0),
  p24 numeric(10,2) not null check (p24 > 0),
  p36 numeric(10,2) not null check (p36 > 0),
  p48 numeric(10,2) not null check (p48 > 0),
  atualizado_em timestamptz not null default now()
);
alter table public.precos_site enable row level security;
drop policy if exists "site le os precos" on public.precos_site;
create policy "site le os precos" on public.precos_site for select to anon, authenticated using (true);
drop policy if exists "dona grava precos" on public.precos_site;
create policy "dona grava precos" on public.precos_site for insert to authenticated
  with check ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
drop policy if exists "dona atualiza precos" on public.precos_site;
create policy "dona atualiza precos" on public.precos_site for update to authenticated
  using ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6')
  with check ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
drop policy if exists "dona apaga precos" on public.precos_site;
create policy "dona apaga precos" on public.precos_site for delete to authenticated
  using ((select auth.uid()) = '1bc554d6-064d-4516-b2d0-1a64e32d6cd6');
grant select on public.precos_site to anon;
grant select, insert, update, delete on public.precos_site to authenticated;
-- Preços iniciais (os mesmos que estavam no código do site)
insert into public.precos_site (modelo_id, nome, ordem, p12, p24, p36, p48) values
  ('iphone-17-pro-max', 'iPhone 17 Pro Max', 0, 689.90, 639.90, 559.90, 539.90),
  ('iphone-17-pro', 'iPhone 17 Pro', 1, 639.90, 599.90, 519.90, 499.90),
  ('iphone-16-pro-max', 'iPhone 16 Pro Max', 2, 659.90, 609.90, 529.90, 509.90),
  ('iphone-16-pro', 'iPhone 16 Pro', 3, 599.90, 559.90, 489.90, 469.90),
  ('iphone-16', 'iPhone 16', 4, 398.90, 379.90, 341.90, 332.40),
  ('iphone-15-pro-max', 'iPhone 15 Pro Max', 5, 629.90, 589.90, 509.90, 489.90),
  ('iphone-15-pro', 'iPhone 15 Pro', 6, 568.90, 521.90, 444.90, 429.90),
  ('iphone-15', 'iPhone 15', 7, 436.90, 395.90, 339.90, 324.90),
  ('iphone-14-pro-max', 'iPhone 14 Pro Max', 8, 509.90, 469.90, 409.90, 399.90),
  ('iphone-14-pro', 'iPhone 14 Pro', 9, 469.90, 439.90, 379.90, 369.90),
  ('iphone-14', 'iPhone 14', 10, 257.00, 247.00, 237.00, 227.00)
on conflict (modelo_id) do nothing;
